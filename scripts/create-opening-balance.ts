
import mongoose from "mongoose";
import dotenv from "dotenv";

import { Decimal } from "decimal.js";

import { Wallet } from "../src/models/wallet.model.js";
import { Account } from "../src/models/account.model.js";
import { JournalEntry } from "../src/models/journal-entry.model.js";
import { JournalLine } from "../src/models/journal-line.model.js";

dotenv.config();

const OPENING_BALANCE = {
  toman: new Decimal("49746565"),
  usdt: new Decimal("350"),
  usdtRate: new Decimal("61882"),
};

const EXPECTED_WALLET_TOTALS = {
  toman: new Decimal("54335774"),
  usdt: new Decimal("150"),
  walletCount: 6,
};

async function createOpeningBalance(): Promise<void> {
  if (!process.env.MONGODB_URI) {
    throw new Error("MONGODB_URI is not configured");
  }

  await mongoose.connect(process.env.MONGODB_URI);
  console.log("Connected database:", mongoose.connection.name);
  console.log("Connected host:", mongoose.connection.host);

 const walletDocuments = await Wallet.find({})
  .select("userId amountToman amountUSDT")
  .lean();

  console.log("Wallet documents:", walletDocuments);

  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const existingEntry = await JournalEntry.findOne({
        sourceType: "OPENING_BALANCE",
      }).session(session);

      if (existingEntry) {
        throw new Error("Opening balance has already been registered");
      }

      const walletTotals = await Wallet.aggregate([
        {
          $group: {
            _id: null,
            totalToman: { $sum: "$amountToman" },
            totalUSDT: { $sum: "$amountUSDT" },
            walletCount: { $sum: 1 },
          },
        },
      ]).session(session);

      if (walletTotals.length !== 1) {
        throw new Error("Could not calculate wallet balances");
      }

      const currentToman = new Decimal(
        String(walletTotals[0].totalToman),
      );

      const currentUSDT = new Decimal(
        String(walletTotals[0].totalUSDT),
      );

      console.log("Wallet totals diagnostic:", {
      currentToman: currentToman.toString(),
      expectedToman: EXPECTED_WALLET_TOTALS.toman.toString(),
      tomanMatch: currentToman.equals(EXPECTED_WALLET_TOTALS.toman),
    
      currentUSDT: currentUSDT.toString(),
      expectedUSDT: EXPECTED_WALLET_TOTALS.usdt.toString(),
      usdtMatch: currentUSDT.equals(EXPECTED_WALLET_TOTALS.usdt),
    
      currentWalletCount: walletTotals[0].walletCount,
      expectedWalletCount: EXPECTED_WALLET_TOTALS.walletCount,
      walletCountMatch:
      walletTotals[0].walletCount === EXPECTED_WALLET_TOTALS.walletCount,
     });

      if (
        !currentToman.equals(EXPECTED_WALLET_TOTALS.toman) ||
        !currentUSDT.equals(EXPECTED_WALLET_TOTALS.usdt) ||
        walletTotals[0].walletCount !== EXPECTED_WALLET_TOTALS.walletCount
      ) {
        throw new Error(
          "Current wallet balances do not match the verified balances",
        );
      }

      const accountCodes = ["1001", "1002", "2001", "2002"];

      const accounts = await Account.find({
        code: { $in: accountCodes },
        isActive: true,
      }).session(session);

      const accountMap = new Map(
        accounts.map((account) => [account.code, account]),
      );

      for (const code of accountCodes) {
        if (!accountMap.has(code)) {
          throw new Error(`Required active account ${code} was not found`);
        }
      }
      const expectedAccounts = [
  { code: "1001", type: "ASSET", currency: "TOMAN", normalBalance: "DEBIT" },
  { code: "1002", type: "ASSET", currency: "USDT", normalBalance: "DEBIT" },
  { code: "2001", type: "LIABILITY", currency: "TOMAN", normalBalance: "CREDIT" },
  { code: "2002", type: "LIABILITY", currency: "USDT", normalBalance: "CREDIT" },
] as const;

for (const expected of expectedAccounts) {
  const account = accountMap.get(expected.code)!;

  if (
    account.type !== expected.type ||
    account.currency !== expected.currency ||
    account.normalBalance !== expected.normalBalance
  ) {
    throw new Error(
      `Account ${expected.code} does not match its expected configuration`,
    );
  }
}

      const usdtBaseToman = OPENING_BALANCE.usdt.mul(
        OPENING_BALANCE.usdtRate,
      );

      const totalAmount = OPENING_BALANCE.toman.add(usdtBaseToman);

      const entry = new JournalEntry({
        sourceType: "OPENING_BALANCE",
        description:
          "ثبت مانده افتتاحیه بر اساس موجودی کیف پول‌ها با نرخ قراردادی ۶۱۸۸۲ تومان؛ این نرخ فرض حسابداری است و نرخ تاریخی واقعی نیست.",
        totalDebitToman: mongoose.Types.Decimal128.fromString(
          totalAmount.toFixed(0),
        ),
        totalCreditToman: mongoose.Types.Decimal128.fromString(
          totalAmount.toFixed(0),
        ),
      });

      await entry.save({ session });

      const lines = [
        {
          entryId: entry._id,
          accountId: accountMap.get("1001")!._id,
          side: "DEBIT",
          currency: "TOMAN",
          amount: OPENING_BALANCE.toman,
          baseAmountToman: OPENING_BALANCE.toman,
        },
        {
          entryId: entry._id,
          accountId: accountMap.get("1002")!._id,
          side: "DEBIT",
          currency: "USDT",
          amount: OPENING_BALANCE.usdt,
          baseAmountToman: usdtBaseToman,
        },
        {
          entryId: entry._id,
          accountId: accountMap.get("2001")!._id,
          side: "CREDIT",
          currency: "TOMAN",
          amount: OPENING_BALANCE.toman,
          baseAmountToman: OPENING_BALANCE.toman,
        },
        {
          entryId: entry._id,
          accountId: accountMap.get("2002")!._id,
          side: "CREDIT",
          currency: "USDT",
          amount: OPENING_BALANCE.usdt,
          baseAmountToman: usdtBaseToman,
        },
      ];

      await JournalLine.insertMany(
        lines.map((line) => ({
          ...line,
          amount: mongoose.Types.Decimal128.fromString(
            line.amount.toFixed(line.currency === "USDT" ? 6 : 0),
          ),
          baseAmountToman: mongoose.Types.Decimal128.fromString(
            line.baseAmountToman.toFixed(0),
          ),
        })),
        { session },
      );

      console.log("Opening balance registered successfully.");
      console.log("Total debit/credit:", totalAmount.toFixed(0));
    });
  } finally {
    await session.endSession();
    await mongoose.disconnect();
  }
}

createOpeningBalance().catch((error) => {
  console.error("Opening balance registration failed:", error);
  process.exitCode = 1;
});

