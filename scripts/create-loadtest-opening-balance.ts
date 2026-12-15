
import mongoose from "mongoose";
import dotenv from "dotenv";
import { Decimal } from "decimal.js";

import { Wallet } from "../src/models/wallet.model.js";
import { Account } from "../src/models/account.model.js";
import { JournalEntry } from "../src/models/journal-entry.model.js";
import { JournalLine } from "../src/models/journal-line.model.js";

dotenv.config({
  path: ".env.loadtest",
  override: true,
});

const USDT_RATE = new Decimal("61882");

async function createLoadTestOpeningBalance(): Promise<void> {
  const mongoUri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB_NAME;

  if (!mongoUri) {
    throw new Error("MONGODB_URI is missing");
  }

  if (dbName !== "usdt_exchange_loadtest") {
    throw new Error("Unsafe database. Load test database required.");
  }

  if (process.env.CONFIRM_LOADTEST_OPENING !== "YES") {
    throw new Error("Set CONFIRM_LOADTEST_OPENING=YES to continue.");
  }

  try {
    await mongoose.connect(mongoUri, { dbName });

    console.log("Connected database:", mongoose.connection.name);

    const session = await mongoose.startSession();

    try {
      await session.withTransaction(async () => {
        const existingEntry = await JournalEntry.findOne({
          sourceType: "OPENING_BALANCE",
        }).session(session);

        if (existingEntry) {
          throw new Error("Load test opening balance already exists.");
        }

        const wallets = await Wallet.aggregate([
          {
            $group: {
              _id: null,
              totalToman: { $sum: "$amountToman" },
              totalUSDT: { $sum: "$amountUSDT" },
              walletCount: { $sum: 1 },
            },
          },
        ]).session(session);

        if (wallets.length !== 1 || wallets[0].walletCount !== 100) {
          throw new Error("Expected exactly 100 load test wallets.");
        }

        const totalToman = new Decimal(String(wallets[0].totalToman));
        const totalUSDT = new Decimal(String(wallets[0].totalUSDT));

        if (
          !totalToman.isFinite() ||
          !totalUSDT.isFinite() ||
          totalToman.isNegative() ||
          totalUSDT.isNegative()
        ) {
          throw new Error("Invalid wallet totals.");
        }

        if (!totalToman.isInteger()) {
          throw new Error("Toman total must be an integer.");
        }

        const usdtBaseToman = totalUSDT.mul(USDT_RATE);

        if (!usdtBaseToman.isInteger()) {
          throw new Error("USDT base value must be an integer.");
        }

        const totalBaseToman = totalToman.add(usdtBaseToman);

        const accountCodes = ["1001", "1002", "2001", "2002"];

        const accounts = await Account.find({
          code: { $in: accountCodes },
          isActive: true,
        }).session(session);

        const accountMap = new Map(
          accounts.map((account) => [account.code, account]),
        );

        const expectedAccounts = [
          { code: "1001", type: "ASSET", currency: "TOMAN", normalBalance: "DEBIT" },
          { code: "1002", type: "ASSET", currency: "USDT", normalBalance: "DEBIT" },
          { code: "2001", type: "LIABILITY", currency: "TOMAN", normalBalance: "CREDIT" },
          { code: "2002", type: "LIABILITY", currency: "USDT", normalBalance: "CREDIT" },
        ] as const;

        for (const expected of expectedAccounts) {
          const account = accountMap.get(expected.code);

          if (
            !account ||
            account.type !== expected.type ||
            account.currency !== expected.currency ||
            account.normalBalance !== expected.normalBalance
          ) {
            throw new Error(
              `Account ${expected.code} is missing or incorrectly configured.`,
            );
          }
        }

        const entry = new JournalEntry({
          sourceType: "OPENING_BALANCE",
          description: "Load test opening balances",
          totalDebitToman: mongoose.Types.Decimal128.fromString(
            totalBaseToman.toFixed(0),
          ),
          totalCreditToman: mongoose.Types.Decimal128.fromString(
            totalBaseToman.toFixed(0),
          ),
        });

        await entry.save({ session });

        const lines = [
          {
            accountId: accountMap.get("1001")!._id,
            side: "DEBIT",
            currency: "TOMAN",
            amount: totalToman,
            baseAmountToman: totalToman,
          },
          {
            accountId: accountMap.get("1002")!._id,
            side: "DEBIT",
            currency: "USDT",
            amount: totalUSDT,
            baseAmountToman: usdtBaseToman,
          },
          {
            accountId: accountMap.get("2001")!._id,
            side: "CREDIT",
            currency: "TOMAN",
            amount: totalToman,
            baseAmountToman: totalToman,
          },
          {
            accountId: accountMap.get("2002")!._id,
            side: "CREDIT",
            currency: "USDT",
            amount: totalUSDT,
            baseAmountToman: usdtBaseToman,
          },
        ];

        await JournalLine.insertMany(
          lines.map((line) => ({
            entryId: entry._id,
            accountId: line.accountId,
            side: line.side,
            currency: line.currency,
            amount: mongoose.Types.Decimal128.fromString(
              line.amount.toFixed(line.currency === "USDT" ? 6 : 0),
            ),
            baseAmountToman: mongoose.Types.Decimal128.fromString(
              line.baseAmountToman.toFixed(0),
            ),
          })),
          { session },
        );

        console.log("Load test opening balance registered.");
        console.log({
          walletCount: wallets[0].walletCount,
          totalToman: totalToman.toFixed(0),
          totalUSDT: totalUSDT.toFixed(6),
          usdtRate: USDT_RATE.toFixed(0),
          totalDebit: totalBaseToman.toFixed(0),
          totalCredit: totalBaseToman.toFixed(0),
        });
      });
    } finally {
      await session.endSession();
    }
  } finally {
    await mongoose.disconnect();
  }
}

createLoadTestOpeningBalance().catch((error: unknown) => {
  console.error("Load test opening balance failed:", error);
  process.exitCode = 1;
});
