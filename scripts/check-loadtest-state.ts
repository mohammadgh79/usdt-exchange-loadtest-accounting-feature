
import mongoose from "mongoose";
import dotenv from "dotenv";
import { Decimal } from "decimal.js";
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
    await mongoose.connect(uri, {
      dbName: DB_NAME,
    });

    if (mongoose.connection.name !== DB_NAME) {
      throw new Error("Connected to an unexpected database.");
    }

    console.log("Database:", mongoose.connection.name);

    // 1. Users and wallets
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

    const zeroTomanWallets = tomanBalances.filter(
      (value) => value.isZero(),
    ).length;

    const zeroUSDTWallets = usdtBalances.filter(
      (value) => value.isZero(),
    ).length;

    console.log("\nUSER AND WALLET SUMMARY:");
    console.log({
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
      zeroTomanWallets,
      zeroUSDTWallets,
    });

    // 2. Opening balance and journal totals
    const openingEntries = await JournalEntry.countDocuments({
      sourceType: "OPENING_BALANCE",
    });

    const journalLines = await JournalLine.aggregate([
      {
        $group: {
          _id: "$side",
          total: {
            $sum: "$baseAmountToman",
          },
        },
      },
    ]);

    console.log("\nJOURNAL SUMMARY:");
    console.log({
      openingEntries,
      journalLineTotals: journalLines.map((line) => ({
        side: line._id,
        total: line.total.toString(),
      })),
    });

    // 3. Full accounting report
    const report = await getAccountingReport();

    console.log("\nTRIAL BALANCE:");
    console.dir(report.trialBalance, { depth: null });

    console.log("\nFINANCIAL POSITION:");
    console.dir(report.financialPosition, { depth: null });

    console.log("\nACCOUNT DETAILS:");
    console.dir(report.accounts, { depth: null });

   // 4. Wallet vs ledger reconciliation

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

const tomanMatches = new Decimal(tomanLedger.balanceToman)
  .eq(totalToman);

const usdtMatches = usdtLedgerBalance.eq(totalUSDT);

console.log("\nWALLET VS LEDGER RECONCILIATION:");

console.log({
  walletToman: totalToman.toString(),
  tomanLiabilityLedger: tomanLedger.balanceToman,
  tomanMatches,

  walletUSDT: totalUSDT.toString(),
  usdtLiabilityCredits: usdtCredit.toString(),
  usdtLiabilityDebits: usdtDebit.toString(),
  usdtLiabilityBalance: usdtLedgerBalance.toString(),
  usdtMatches,
});

  console.log("\nFINAL ACCOUNTING CHECKS:");

  console.log({
    trialBalanceBalanced: report.trialBalance.isBalanced,
    accountingEquationBalanced:
      report.financialPosition.accountingEquationBalanced,
    openingBalanceEntryCountIsOne: openingEntries === 1,
    walletCountMatchesUserCount: wallets.length === userCount,
    allWalletTomanBalancesNonNegative:
      tomanBalances.every((value) => value.gte(0)),
    allWalletUSDTBalancesNonNegative:
      usdtBalances.every((value) => value.gte(0)),
    tomanLedgerMatchesWallets: tomanMatches,
    usdtLedgerMatchesWallets: usdtMatches,
  });

  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("State check failed:", error);
  process.exitCode = 1;
});