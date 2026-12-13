
import mongoose, { Types } from "mongoose";
import { Decimal } from "decimal.js";

import { Wallet } from "../models/wallet.model.js";
import { Withdraw } from "../models/withdraw.model.js";
import { Transaction } from "../models/transaction.model.js";
import { Account } from "../models/account.model.js";

import { AppError } from "../utils/AppError.js";

import { getTransactionLimits } from "./transaction-limit.service.js";
import { createJournalEntry } from "./accounting.service.js";

function validateWithdrawAmount(amount: string): Decimal {
  if (typeof amount !== "string" || !/^\d+$/.test(amount)) {
    throw new AppError("مبلغ برداشت معتبر نیست", 400);
  }

  const parsedAmount = new Decimal(amount);

  if (!parsedAmount.isFinite() || parsedAmount.lte(0)) {
    throw new AppError(
      "مبلغ برداشت باید بیشتر از صفر باشد",
      400,
    );
  }

  return parsedAmount;
}

function validateIdempotencyKey(key: string): string {
  if (
    typeof key !== "string" ||
    !key.trim() ||
    key.trim().length > 128
  ) {
    throw new AppError(
      "کلید یکتای درخواست معتبر نیست",
      400,
    );
  }

  return key.trim();
}

function isIdempotencyDuplicateError(
  error: unknown,
): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const mongoError = error as {
    code?: unknown;
    keyPattern?: Record<string, unknown>;
    message?: string;
  };

  if (mongoError.code !== 11000) {
    return false;
  }

  const keyPattern = mongoError.keyPattern;

  if (
    keyPattern?.userId === 1 &&
    keyPattern?.idempotencyKey === 1
  ) {
    return true;
  }

  return (
    typeof mongoError.message === "string" &&
    mongoError.message.includes(
      "userId_1_idempotencyKey_1",
    )
  );
}

async function getExistingWithdraw(
  userId: Types.ObjectId,
  idempotencyKey: string,
  amount: Decimal,
) {
  const withdraw = await Withdraw.findOne({
    userId,
    idempotencyKey,
  });

  if (!withdraw) {
    return null;
  }

  const existingAmount = new Decimal(
    withdraw.amountToman.toString(),
  );

  if (!existingAmount.eq(amount)) {
    throw new AppError(
      "این کلید قبلاً برای مبلغ دیگری استفاده شده است",
      409,
    );
  }

  const [wallet, transaction] = await Promise.all([
    Wallet.findOne({ userId }),
    Transaction.findById(withdraw.transactionId),
  ]);

  if (!wallet || !transaction) {
    throw new AppError(
      "اطلاعات درخواست برداشت ناقص است",
      500,
    );
  }

  return {
    wallet,
    withdraw,
    transaction,
  };
}

async function createWithdrawJournalEntry(
  transactionId: Types.ObjectId,
  amount: Decimal,
  session: mongoose.ClientSession,
) {
  const accounts = await Account.find({
    code: { $in: ["1001", "2001"] },
    isActive: true,
  }).session(session);

  const assetAccount = accounts.find(
    (account) => account.code === "1001",
  );

  const liabilityAccount = accounts.find(
    (account) => account.code === "2001",
  );

  if (!assetAccount || !liabilityAccount) {
    throw new AppError(
      "حساب‌های سیستمی برداشت پیدا نشدند یا غیرفعال هستند",
      500,
    );
  }

  if (
    assetAccount.currency !== "TOMAN" ||
    liabilityAccount.currency !== "TOMAN"
  ) {
    throw new AppError(
      "ارز حساب‌های حسابداری برداشت معتبر نیست",
      500,
    );
  }
  if (
  assetAccount.type !== "ASSET" ||
  assetAccount.normalBalance !== "DEBIT" ||
  liabilityAccount.type !== "LIABILITY" ||
  liabilityAccount.normalBalance !== "CREDIT"
) {
  throw new AppError(
    "Accounting system account configuration is invalid",
    500,
  );
}

  const amountString = amount.toFixed(0);

  await createJournalEntry(
    {
      transactionId,
      sourceType: "WITHDRAW",
      description: "ثبت حسابداری برداشت تومانی",
      lines: [
        {
          accountId: liabilityAccount._id,
          side: "DEBIT",
          currency: "TOMAN",
          amount: amountString,
          baseAmountToman: amountString,
        },
        {
          accountId: assetAccount._id,
          side: "CREDIT",
          currency: "TOMAN",
          amount: amountString,
          baseAmountToman: amountString,
        },
      ],
    },
    session,
  );
}

export async function createWithdraw(
  userId: Types.ObjectId,
  amountToman: string,
  idempotencyKey: string,
) {
  const amount = validateWithdrawAmount(amountToman);
  const key = validateIdempotencyKey(idempotencyKey);

  const existingWithdraw = await getExistingWithdraw(
    userId,
    key,
    amount,
  );

  if (existingWithdraw) {
    return existingWithdraw;
  }

  const limits = await getTransactionLimits();

  const minWithdrawAmount = new Decimal(
    limits.withdrawMinToman.toString(),
  );

  const maxWithdrawAmount = new Decimal(
    limits.withdrawMaxToman.toString(),
  );

  if (amount.lt(minWithdrawAmount)) {
    throw new AppError(
      `حداقل مبلغ برداشت ${minWithdrawAmount.toString()} تومان است`,
      400,
    );
  }

  if (amount.gt(maxWithdrawAmount)) {
    throw new AppError(
      `حداکثر مبلغ برداشت ${maxWithdrawAmount.toString()} تومان است`,
      400,
    );
  }

  const amount128 = Types.Decimal128.fromString(
    amount.toString(),
  );

  const negativeAmount128 = Types.Decimal128.fromString(
    amount.negated().toString(),
  );

  const zero128 = Types.Decimal128.fromString("0");

  const withdrawId = new Types.ObjectId();
  const transactionId = new Types.ObjectId();

  const session = await mongoose.startSession();

  try {
    const result = await session.withTransaction(async () => {
      const currentWallet = await Wallet.findOne({
        userId,
      }).session(session);

      if (!currentWallet) {
        throw new AppError("کیف پول پیدا نشد", 404);
      }

      const updatedWallet = await Wallet.findOneAndUpdate(
        {
          userId,
          amountToman: { $gte: amount128 },
        },
        {
          $inc: {
            amountToman: negativeAmount128,
          },
        },
        {
          session,
          returnDocument: "after",
        },
      );

      const withdrawStatus: "COMPLETED" | "REJECTED" =
        updatedWallet ? "COMPLETED" : "REJECTED";

      const withdraw = new Withdraw({
        _id: withdrawId,
        userId,
        amountToman: amount128,
        status: withdrawStatus,
        transactionId,
        idempotencyKey: key,
      });

      await withdraw.save({ session });

      const transaction = new Transaction({
        _id: transactionId,
        userId,
        type: "WITHDRAW",
        status: withdrawStatus,
        amountToman: amount128,
        amountUSDT: zero128,
        withdrawalId: withdrawId,
      });

      await transaction.save({ session });

      const finalWallet = await Wallet.findByIdAndUpdate(
        currentWallet._id,
        {
          $push: {
            transactions: transactionId,
          },
        },
        {
          session,
          returnDocument: "after",
        },
      );

      if (!finalWallet) {
        throw new AppError(
          "به‌روزرسانی کیف پول انجام نشد",
          500,
        );
      }

      if (updatedWallet) {
        await createWithdrawJournalEntry(
          transactionId,
          amount,
          session,
        );
      }

      return {
        wallet: finalWallet,
        withdraw,
        transaction,
      };
    });

    return result;
  } catch (error: unknown) {
    if (isIdempotencyDuplicateError(error)) {
      const existing = await getExistingWithdraw(
        userId,
        key,
        amount,
      );

      if (existing) {
        return existing;
      }
    }

    throw error;
  } finally {
    await session.endSession();
  }
}
