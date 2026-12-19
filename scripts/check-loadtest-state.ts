
import mongoose from "mongoose";
import dotenv from "dotenv";
import { Decimal } from "decimal.js";
import { mkdir, writeFile } from "node:fs/promises";

import { Account } from "../src/models/account.model.js";
import { getAccountingReport } from "../src/services/accounting-report.service.js";
import { Wallet } from "../src/models/wallet.model.js";
import { User } from "../src/models/user.model.js";
import { JournalEntry } from "../src/models/journal-entry.model.js";
import { JournalLine } from "../src/models/journal-line.model.js";

dotenv.config({
  path: ".env.loadtest",
  override: true,
});

const DB_NAME = "usdt_exchange_loadtest";

function sumDecimals(values: string[]): Decimal {
  return values.reduce(
    (total, value) => total.plus(value),
    new Decimal(0),
  );
}

async function main(): Promise<void> {
  if (process.env.MONGODB_DB_NAME !== DB_NAME) {
    throw new Error("Unsafe database: unexpected database name.");
  }

  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error("MONGODB_URI missing.");
  }

  try {
    await mongoose.connect(uri, { dbName: DB_NAME });

    if (mongoose.connection.name !== DB_NAME) {
      throw new Error("Connected to an unexpected database.");
    }

    const [userCount, wallets] = await Promise.all([
      User.countDocuments({}),
      Wallet.find({}).lean(),
    ]);

    const tomanBalances = wallets.map(
      (wallet) => new Decimal(wallet.amountToman.toString()),
    );

    const usdtBalances = wallets.map(
      (wallet) => new Decimal(wallet.amountUSDT.toString()),
    );

    const totalToman = sumDecimals(
      tomanBalances.map((value) => value.toString()),
    );

    const totalUSDT = sumDecimals(
      usdtBalances.map((value) => value.toString()),
    );

    const openingEntries = await JournalEntry.countDocuments({
      sourceType: "OPENING_BALANCE",
    });

    const journalLines = await JournalLine.aggregate([
      {
        $group: {
          _id: "$side",
          total: { $sum: "$baseAmountToman" },
        },
      },
    ]);

    const report = await getAccountingReport();

    const tomanLiabilityAccount = await Account.findOne({
      code: "2001",
      isActive: true,
    });

    const usdtLiabilityAccount = await Account.findOne({
      code: "2002",
      isActive: true,
    });

    if (!tomanLiabilityAccount || !usdtLiabilityAccount) {
      throw new Error("Required liability accounts not found.");
    }

    const tomanLedger = report.accounts.find(
      (account) => account.code === "2001",
    );

    if (!tomanLedger) {
      throw new Error("Toman liability account missing from report.");
    }

    const usdtJournalLines = await JournalLine.find({
      accountId: usdtLiabilityAccount._id,
    }).lean();

    let usdtCredit = new Decimal(0);
    let usdtDebit = new Decimal(0);

    for (const line of usdtJournalLines) {
      const amount = new Decimal(line.amount.toString());

      if (line.currency !== "USDT") {
        throw new Error("Unexpected currency in USDT liability account.");
      }

      if (line.side === "CREDIT") {
        usdtCredit = usdtCredit.plus(amount);
      } else if (line.side === "DEBIT") {
        usdtDebit = usdtDebit.plus(amount);
      }
    }

    const usdtLedgerBalance = usdtCredit.minus(usdtDebit);

    const checks = {
      trialBalanceBalanced: report.trialBalance.isBalanced,
      accountingEquationBalanced:
        report.financialPosition.accountingEquationBalanced,
      openingBalanceEntryCountIsOne: openingEntries === 1,
      walletCountMatchesUserCount: wallets.length === userCount,
      allWalletTomanBalancesNonNegative:
        tomanBalances.every((value) => value.gte(0)),
      allWalletUSDTBalancesNonNegative:
        usdtBalances.every((value) => value.gte(0)),
      tomanLedgerMatchesWallets: new Decimal(tomanLedger.balanceToman)
        .eq(totalToman),
      usdtLedgerMatchesWallets: usdtLedgerBalance.eq(totalUSDT),
    };

    const passed = Object.values(checks).every(Boolean);

    const snapshot = {
      capturedAt: new Date().toISOString(),
      database: mongoose.connection.name,
      userCount,
      walletCount: wallets.length,
      totalToman: totalToman.toString(),
      totalUSDT: totalUSDT.toString(),
      minimumToman: tomanBalances.length
        ? Decimal.min(...tomanBalances).toString()
        : null,
      maximumToman: tomanBalances.length
        ? Decimal.max(...tomanBalances).toString()
        : null,
      minimumUSDT: usdtBalances.length
        ? Decimal.min(...usdtBalances).toString()
        : null,
      maximumUSDT: usdtBalances.length
        ? Decimal.max(...usdtBalances).toString()
        : null,
      negativeTomanWallets: tomanBalances.filter((v) => v.lt(0)).length,
      negativeUSDTWallets: usdtBalances.filter((v) => v.lt(0)).length,
      openingEntries,
      journalLineTotals: journalLines.map((line) => ({
        side: line._id,
        total: line.total.toString(),
      })),
      trialBalance: report.trialBalance,
      financialPosition: report.financialPosition,
      accounts: report.accounts,
      walletVsLedger: {
        walletToman: totalToman.toString(),
        tomanLiabilityLedger: tomanLedger.balanceToman,
        walletUSDT: totalUSDT.toString(),
        usdtLiabilityCredits: usdtCredit.toString(),
        usdtLiabilityDebits: usdtDebit.toString(),
        usdtLiabilityBalance: usdtLedgerBalance.toString(),
      },
      checks,
      passed,
    };

    const reportDir = "reports/load-tests/state-checks";
    await mkdir(reportDir, { recursive: true });

    const filename = `${reportDir}/${Date.now()}.json`;

    await writeFile(filename, JSON.stringify(snapshot, null, 2));

    console.log("\nLOAD TEST STATE");
    console.log(JSON.stringify(snapshot, null, 2));
    console.log("\nSaved:", filename);
    console.log("ALL CHECKS:", passed ? "PASSED" : "FAILED");

    if (!passed) {
      process.exitCode = 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("State check failed:", error);
  process.exitCode = 1;
});
