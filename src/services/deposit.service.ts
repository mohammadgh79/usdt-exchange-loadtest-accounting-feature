
import mongoose, { Types } from "mongoose";
import { Decimal } from "decimal.js";

import { Deposit } from "../models/deposit.model.js";
import { Wallet } from "../models/wallet.model.js";
import { Transaction } from "../models/transaction.model.js";
import { Account } from "../models/account.model.js";

import { AppError } from "../utils/AppError.js";

import { getTransactionLimits } from "./transaction-limit.service.js";
import { createJournalEntry } from "./accounting.service.js";

function validateDepositAmount(amount: string): Decimal {
  if (typeof amount !== "string" || !/^\d+$/.test(amount)) {
    throw new AppError("Invalid deposit amount", 400);
  }

  const parsedAmount = new Decimal(amount);

  if (!parsedAmount.isFinite() || parsedAmount.lte(0)) {
    throw new AppError(
      "Deposit amount must be greater than zero",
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
    throw new AppError("Invalid idempotency key", 400);
  }

  return key.trim();
}

async function getExistingDeposit(
  userId: Types.ObjectId,
  idempotencyKey: string,
  amount: Decimal,
) {
  const deposit = await Deposit.findOne({
    userId,
    idempotencyKey,
  });

  if (!deposit) {
    return null;
  }

  const existingAmount = new Decimal(
    deposit.amountToman.toString(),
  );

  if (!existingAmount.eq(amount)) {
    throw new AppError(
      "This idempotency key was already used for another amount",
      409,
    );
  }

  const [wallet, transaction] = await Promise.all([
    Wallet.findOne({ userId }),
    Transaction.findById(deposit.transactionId),
  ]);

  if (!wallet || !transaction) {
    throw new AppError(
      "Incomplete deposit information",
      500,
    );
  }

  return {
    wallet,
    deposit,
    transaction,
  };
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

async function createDepositJournalEntry(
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
      "Deposit accounting system accounts are missing or inactive",
      500,
    );
  }

  if (
    assetAccount.currency !== "TOMAN" ||
    liabilityAccount.currency !== "TOMAN"
  ) {
    throw new AppError(
      "Deposit accounting account currency is invalid",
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
      sourceType: "DEPOSIT",
      description: "ثبت حسابداری واریز تومانی",
      lines: [
        {
          accountId: assetAccount._id,
          side: "DEBIT",
          currency: "TOMAN",
          amount: amountString,
          baseAmountToman: amountString,
        },
        {
          accountId: liabilityAccount._id,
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

export async function createDeposit(
  userId: Types.ObjectId,
  amountToman: string,
  idempotencyKey: string,
) {
  const amount = validateDepositAmount(amountToman);
  const key = validateIdempotencyKey(idempotencyKey);

  const existingDeposit = await getExistingDeposit(
    userId,
    key,
    amount,
  );

  if (existingDeposit) {
    return existingDeposit;
  }

  const limits = await getTransactionLimits();

  const minDepositAmount = new Decimal(
    limits.depositMinToman.toString(),
  );

  const maxDepositAmount = new Decimal(
    limits.depositMaxToman.toString(),
  );

  if (amount.lt(minDepositAmount)) {
    throw new AppError(
      `Minimum deposit amount is ${minDepositAmount.toString()} Toman`,
      400,
    );
  }

  if (amount.gt(maxDepositAmount)) {
    throw new AppError(
      `حداکثر مبلغ واریز ${maxDepositAmount.toString()} تومان است`,
      400,
    );
  }

  const amount128 = Types.Decimal128.fromString(
    amount.toString(),
  );

  const zero128 = Types.Decimal128.fromString("0");

  const depositId = new Types.ObjectId();
  const transactionId = new Types.ObjectId();

  const session = await mongoose.startSession();

  try {
    const result = await session.withTransaction(async () => {
      const wallet = await Wallet.findOne({
        userId,
      }).session(session);

      if (!wallet) {
        throw new AppError("Wallet not found", 404);
      }

      const walletAmount = new Decimal(
        wallet.amountToman.toString(),
      );

      const newBalance = walletAmount.plus(amount);

      wallet.amountToman = Types.Decimal128.fromString(
        newBalance.toFixed(0),
      );

      wallet.transactions.push(transactionId);

      await wallet.save({ session });

      const [transaction] = await Transaction.create(
        [
          {
            _id: transactionId,
            userId,
            type: "DEPOSIT",
            status: "COMPLETED",
            amountToman: amount128,
            amountUSDT: zero128,
            depositId,
          },
        ],
        { session },
      );

      if (!transaction) {
        throw new AppError(
          "Deposit transaction creation failed",
          500,
        );
      }

      const [deposit] = await Deposit.create(
        [
          {
            _id: depositId,
            userId,
            amountToman: amount128,
            transactionId,
            idempotencyKey: key,
            status: "COMPLETED",
          },
        ],
        { session },
      );

      if (!deposit) {
        throw new AppError(
          "Deposit creation failed",
          500,
        );
      }

      await createDepositJournalEntry(
        transactionId,
        amount,
        session,
      );

      return {
        wallet,
        deposit,
        transaction,
      };
    });

    return result;
  } catch (error: unknown) {
    if (isIdempotencyDuplicateError(error)) {
      const existing = await getExistingDeposit(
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
