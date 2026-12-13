
import mongoose, { Types } from "mongoose";
import { Decimal } from "decimal.js";

import { Order } from "../models/order.model.js";
import { Account } from "../models/account.model.js";
import { JournalEntry } from "../models/journal-entry.model.js";
import { JournalLine } from "../models/journal-line.model.js";
import { Transaction } from "../models/transaction.model.js";

import type { JournalSourceType } from "../models/journal-entry.interface.js";
import type { JournalSide } from "../models/journal-line.interface.js";

interface JournalLineInput {
  accountId: Types.ObjectId;
  side: JournalSide;
  currency: "TOMAN" | "USDT";
  amount: string;
  baseAmountToman: string;
}

interface CreateJournalEntryInput {
  transactionId: Types.ObjectId;
  sourceType: JournalSourceType;
  description: string;
  lines: JournalLineInput[];
}

interface CreateBuyJournalEntryInput {
  transactionId: Types.ObjectId;
  amountUSDT: string;
  totalToman: string;
  feeToman: string;
  taxToman: string;
  finalAmountToman: string;
}

interface CreateSellJournalEntryInput {
  transactionId: Types.ObjectId;
  amountUSDT: string;
  totalToman: string;
  feeToman: string;
  taxToman: string;
  finalAmountToman: string;
}

interface ValidatedTomanAmounts {
  total: Decimal;
  fee: Decimal;
  tax: Decimal;
  finalAmount: Decimal;
}

function validateTomanAmounts(
  input: {
    totalToman: string;
    feeToman: string;
    taxToman: string;
    finalAmountToman: string;
  },
  errorMessage: string,
): ValidatedTomanAmounts {
  const total = new Decimal(input.totalToman);
  const fee = new Decimal(input.feeToman);
  const tax = new Decimal(input.taxToman);
  const finalAmount = new Decimal(input.finalAmountToman);

  const values = [total, fee, tax, finalAmount];

  if (
    values.some(
      (value) =>
        !value.isFinite() ||
        value.lt(0) ||
        !value.isInteger(),
    ) ||
    total.lte(0) ||
    finalAmount.lte(0)
  ) {
    throw new Error(errorMessage);
  }

  return {
    total,
    fee,
    tax,
    finalAmount,
  };
}

function validateUsdtAmount(amount: string): Decimal {
  const value = new Decimal(amount);

  if (
    !value.isFinite() ||
    value.lte(0) ||
    value.decimalPlaces() > 6
  ) {
    throw new Error("مقدار USDT برای ثبت حسابداری معتبر نیست");
  }

  return value;
}

async function getSystemAccounts(
  codes: string[],
  session: mongoose.ClientSession,
) {
  const accounts = await Account.find({
    code: { $in: codes },
    isActive: true,
  }).session(session);

  const accountMap = new Map(
    accounts.map((account) => [account.code, account]),
  );

  for (const code of codes) {
    if (!accountMap.has(code)) {
      throw new Error(
        `حساب سیستمی ${code} پیدا نشد یا غیرفعال است`,
      );
    }
  }

  return accountMap;
}

function getRequiredAccount(
  accountMap: Map<string, InstanceType<typeof Account>>,
  code: string,
) {
  const account = accountMap.get(code);

  if (!account) {
    throw new Error(`حساب سیستمی ${code} پیدا نشد`);
  }

  return account;
}

// بررسی تطابق مبالغ ورودی حسابداری با اطلاعات ذخیره‌شده در Order
async function validateOrderAmounts(
  input: CreateBuyJournalEntryInput | CreateSellJournalEntryInput,
  sourceType: "BUY" | "SELL",
  session: mongoose.ClientSession,
) {
  const order = await Order.findOne({
    transactionId: input.transactionId,
    type: sourceType,
    status: "COMPLETED",
  }).session(session);

  if (!order) {
    throw new Error("سفارش تکمیل‌شده متناظر با تراکنش پیدا نشد");
  }

  const checks = [
    new Decimal(order.amount.toString()).eq(input.amountUSDT),
    new Decimal(order.total.toString()).eq(input.totalToman),
    new Decimal(order.fee.toString()).eq(input.feeToman),
    new Decimal(order.tax.toString()).eq(input.taxToman),
    new Decimal(order.finalAmount.toString()).eq(
      input.finalAmountToman,
    ),
  ];

  if (checks.some((isValid) => !isValid)) {
    throw new Error(
      "مبالغ ورودی حسابداری با اطلاعات سفارش مطابقت ندارند",
    );
  }

  // کنترل محاسبه مبلغ کل با قیمت ثبت‌شده هنگام انجام سفارش
  const calculatedTotal = new Decimal(order.price.toString())
    .mul(new Decimal(order.amount.toString()))
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

  if (!calculatedTotal.eq(order.total.toString())) {
    throw new Error("مبلغ کل سفارش با قیمت و مقدار آن مطابقت ندارد");
  }

  return order;
}

export async function createJournalEntry(
  input: CreateJournalEntryInput,
  session: mongoose.ClientSession,
) {
  const { transactionId, sourceType, description, lines } = input;

  const sourceTransaction = await Transaction.findById(
    transactionId,
  ).session(session);

  if (
    !sourceTransaction ||
    sourceTransaction.status !== "COMPLETED" ||
    sourceTransaction.type !== sourceType
  ) {
    throw new Error(
      "تراکنش مبدأ برای ثبت سند حسابداری معتبر نیست",
    );
  }

  // کنترل ارتباط Order و Transaction برای خرید و فروش
  if (sourceType === "BUY" || sourceType === "SELL") {
    if (!sourceTransaction.orderId) {
      throw new Error("شناسه سفارش در تراکنش وجود ندارد");
    }

    const order = await Order.findOne({
      _id: sourceTransaction.orderId,
      transactionId: sourceTransaction._id,
      type: sourceType,
      status: "COMPLETED",
    }).session(session);

    if (!order) {
      throw new Error(
        "سفارش متناظر با تراکنش معتبر یا تکمیل‌شده نیست",
      );
    }

    if (
      !new Decimal(sourceTransaction.amountUSDT.toString()).eq(
        order.amount.toString(),
      )
    ) {
      throw new Error(
        "مقدار USDT تراکنش با سفارش مطابقت ندارد",
      );
    }

    if (
      !new Decimal(sourceTransaction.amountToman.toString()).eq(
        order.finalAmount.toString(),
      )
    ) {
      throw new Error(
        "مبلغ تومانی تراکنش با سفارش مطابقت ندارد",
      );
    }
  }

  if (!Array.isArray(lines) || lines.length < 2) {
    throw new Error(
      "سند حسابداری باید حداقل دو ردیف داشته باشد",
    );
  }

  for (const line of lines) {
    const amount = new Decimal(line.amount);
    const baseAmount = new Decimal(line.baseAmountToman);

    if (
      !amount.isFinite() ||
      !baseAmount.isFinite() ||
      amount.lte(0) ||
      baseAmount.lte(0)
    ) {
      throw new Error("مبلغ ردیف حسابداری معتبر نیست");
    }

    if (!baseAmount.isInteger()) {
      throw new Error(
        "مبلغ مبنای تومانی باید عدد صحیح باشد",
      );
    }

    if (
      line.currency === "TOMAN" &&
      (!amount.isInteger() || !amount.eq(baseAmount))
    ) {
      throw new Error("مبلغ ردیف تومانی معتبر نیست");
    }

    if (line.currency === "USDT") {
      if (amount.decimalPlaces() > 6) {
        throw new Error("تعداد اعشار USDT معتبر نیست");
      }
    } else if (line.currency !== "TOMAN") {
      throw new Error("ارز ردیف حسابداری معتبر نیست");
    }

    if (
      line.side !== "DEBIT" &&
      line.side !== "CREDIT"
    ) {
      throw new Error("نوع گردش حسابداری معتبر نیست");
    }
  }

  const actualDebit = lines
    .filter((line) => line.side === "DEBIT")
    .reduce(
      (sum, line) =>
        sum.plus(new Decimal(line.baseAmountToman)),
      new Decimal(0),
    );

  const actualCredit = lines
    .filter((line) => line.side === "CREDIT")
    .reduce(
      (sum, line) =>
        sum.plus(new Decimal(line.baseAmountToman)),
      new Decimal(0),
    );

  if (!actualDebit.eq(actualCredit)) {
    throw new Error("سند حسابداری متوازن نیست");
  }

  const accountIds = [
    ...new Set(lines.map((line) => line.accountId.toString())),
  ];

  const accounts = await Account.find({
    _id: { $in: accountIds },
    isActive: true,
  }).session(session);

  if (accounts.length !== accountIds.length) {
    throw new Error(
      "یکی از حساب‌های حسابداری موجود یا فعال نیست",
    );
  }

  const accountMap = new Map(
    accounts.map((account) => [
      account._id.toString(),
      account,
    ]),
  );

  for (const line of lines) {
    const account = accountMap.get(line.accountId.toString());

    if (!account) {
      throw new Error("حساب حسابداری معتبر نیست");
    }

    if (account.currency !== line.currency) {
      throw new Error("ارز ردیف با ارز حساب مطابقت ندارد");
    }

    if (
      !["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"].includes(
        account.type,
      )
    ) {
      throw new Error("نوع حساب حسابداری معتبر نیست");
    }

    if (
      (account.type === "ASSET" || account.type === "EXPENSE") &&
      account.normalBalance !== "DEBIT"
    ) {
      throw new Error("ماهیت حساب بدهکار معتبر نیست");
    }

    if (
      (account.type === "LIABILITY" ||
        account.type === "EQUITY" ||
        account.type === "REVENUE") &&
      account.normalBalance !== "CREDIT"
    ) {
      throw new Error("ماهیت حساب بستانکار معتبر نیست");
    }
  }

  const [entry] = await JournalEntry.create(
    [
      {
        transactionId,
        sourceType,
        description,
        totalDebitToman: Types.Decimal128.fromString(
          actualDebit.toFixed(0),
        ),
        totalCreditToman: Types.Decimal128.fromString(
          actualCredit.toFixed(0),
        ),
      },
    ],
    { session },
  );

  if (!entry) {
    throw new Error("Journal entry creation failed");
  }

  const journalLines = lines.map((line) => ({
    entryId: entry._id,
    accountId: line.accountId,
    side: line.side,
    currency: line.currency,
    amount: Types.Decimal128.fromString(line.amount),
    baseAmountToman: Types.Decimal128.fromString(
      line.baseAmountToman,
    ),
  }));

  await JournalLine.insertMany(journalLines, {
    session,
    ordered: true,
  });

  return entry;
}

export async function createBuyJournalEntry(
  input: CreateBuyJournalEntryInput,
  session: mongoose.ClientSession,
) {
  const { total, fee, tax, finalAmount } =
    validateTomanAmounts(
      input,
      "مبالغ تومانی خرید معتبر نیستند",
    );

  const amountUSDT = validateUsdtAmount(input.amountUSDT);

  if (!total.plus(fee).plus(tax).eq(finalAmount)) {
    throw new Error(
      "محاسبات سند حسابداری خرید معتبر نیست",
    );
  }

  await validateOrderAmounts(input, "BUY", session);

  const accountMap = await getSystemAccounts(
    ["2001", "2002", "2003", "4001"],
    session,
  );

  const tomanLiability = getRequiredAccount(accountMap, "2001");
  const usdtLiability = getRequiredAccount(accountMap, "2002");
  const taxPayable = getRequiredAccount(accountMap, "2003");
  const feeRevenue = getRequiredAccount(accountMap, "4001");

  return createJournalEntry(
    {
      transactionId: input.transactionId,
      sourceType: "BUY",
      description: "ثبت حسابداری خرید USDT",
      lines: [
        {
          accountId: tomanLiability._id,
          side: "DEBIT",
          currency: "TOMAN",
          amount: finalAmount.toFixed(0),
          baseAmountToman: finalAmount.toFixed(0),
        },
        {
          accountId: usdtLiability._id,
          side: "CREDIT",
          currency: "USDT",
          amount: amountUSDT.toString(),
          baseAmountToman: total.toFixed(0),
        },
        {
          accountId: feeRevenue._id,
          side: "CREDIT",
          currency: "TOMAN",
          amount: fee.toFixed(0),
          baseAmountToman: fee.toFixed(0),
        },
        {
          accountId: taxPayable._id,
          side: "CREDIT",
          currency: "TOMAN",
          amount: tax.toFixed(0),
          baseAmountToman: tax.toFixed(0),
        },
      ],
    },
    session,
  );
}

export async function createSellJournalEntry(
  input: CreateSellJournalEntryInput,
  session: mongoose.ClientSession,
) {
  const { total, fee, tax, finalAmount } =
    validateTomanAmounts(
      input,
      "مبالغ تومانی فروش معتبر نیستند",
    );

  const amountUSDT = validateUsdtAmount(input.amountUSDT);

  if (!finalAmount.plus(fee).plus(tax).eq(total)) {
    throw new Error(
      "محاسبات سند حسابداری فروش معتبر نیست",
    );
  }

  await validateOrderAmounts(input, "SELL", session);

  const accountMap = await getSystemAccounts(
    ["2001", "2002", "2003", "4001"],
    session,
  );

  const tomanLiability = getRequiredAccount(accountMap, "2001");
  const usdtLiability = getRequiredAccount(accountMap, "2002");
  const taxPayable = getRequiredAccount(accountMap, "2003");
  const feeRevenue = getRequiredAccount(accountMap, "4001");

  return createJournalEntry(
    {
      transactionId: input.transactionId,
      sourceType: "SELL",
      description: "ثبت حسابداری فروش USDT",
      lines: [
        {
          accountId: usdtLiability._id,
          side: "DEBIT",
          currency: "USDT",
          amount: amountUSDT.toString(),
          baseAmountToman: total.toFixed(0),
        },
        {
          accountId: tomanLiability._id,
          side: "CREDIT",
          currency: "TOMAN",
          amount: finalAmount.toFixed(0),
          baseAmountToman: finalAmount.toFixed(0),
        },
        {
          accountId: feeRevenue._id,
          side: "CREDIT",
          currency: "TOMAN",
          amount: fee.toFixed(0),
          baseAmountToman: fee.toFixed(0),
        },
        {
          accountId: taxPayable._id,
          side: "CREDIT",
          currency: "TOMAN",
          amount: tax.toFixed(0),
          baseAmountToman: tax.toFixed(0),
        },
      ],
    },
    session,
  );
}
