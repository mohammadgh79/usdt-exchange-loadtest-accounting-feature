
import { Decimal } from "decimal.js";

import { Account } from "../models/account.model.js";
import { JournalLine } from "../models/journal-line.model.js";
import { JournalEntry } from "../models/journal-entry.model.js";
import { Wallet } from "../models/wallet.model.js";

interface AggregatedAccountTotals {
  _id: unknown;
  debit: unknown;
  credit: unknown;
}

interface AggregatedTrialBalance {
  debit: unknown;
  credit: unknown;
}

function toDecimal(value: unknown): Decimal {
  if (value === null || value === undefined) {
    return new Decimal(0);
  }

  return new Decimal(String(value));
}

function formatAmount(value: Decimal): string {
  return value.toFixed(0);
}

export async function getAccountingReport() {
  const [accounts, accountTotals, trialResults, wallets, journalCounts, recentEntries] = await Promise.all([
    Account.find({})
      .select("code name type currency normalBalance isActive")
      .sort({ code: 1 })
      .lean(),

    JournalLine.aggregate<AggregatedAccountTotals>([
      {
        $group: {
          _id: "$accountId",
          debit: { $sum: { $cond: [{ $eq: ["$side", "DEBIT"] }, "$baseAmountToman", 0] } },
          credit: { $sum: { $cond: [{ $eq: ["$side", "CREDIT"] }, "$baseAmountToman", 0] } },
        },
      },
    ]),

    JournalLine.aggregate<AggregatedTrialBalance>([
      {
        $group: {
          _id: null,
          debit: { $sum: { $cond: [{ $eq: ["$side", "DEBIT"] }, "$baseAmountToman", 0] } },
          credit: { $sum: { $cond: [{ $eq: ["$side", "CREDIT"] }, "$baseAmountToman", 0] } },
        },
      },
    ]),

    Wallet.aggregate<{ totalToman: unknown; totalUSDT: unknown; walletCount: number }>([
      {
        $group: {
          _id: null,
          totalToman: { $sum: "$amountToman" },
          totalUSDT: { $sum: "$amountUSDT" },
          walletCount: { $sum: 1 },
        },
      },
    ]),

    JournalEntry.aggregate<{ _id: string; count: number; totalDebitToman: unknown; totalCreditToman: unknown }>([
      {
        $group: {
          _id: "$sourceType",
          count: { $sum: 1 },
          totalDebitToman: { $sum: "$totalDebitToman" },
          totalCreditToman: { $sum: "$totalCreditToman" },
        },
      },
      { $sort: { _id: 1 } },
    ]),

    JournalEntry.find({})
      .select("sourceType description totalDebitToman totalCreditToman createdAt")
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
  ]);

  const usdtLiabilityAccount = accounts.find((account) => account.code === "2002");
  const tomanLiabilityAccount = accounts.find((account) => account.code === "2001");

  const [usdtLedgerLines] = usdtLiabilityAccount
    ? await JournalLine.aggregate<{ debit: unknown; credit: unknown }>([
        { $match: { accountId: usdtLiabilityAccount._id, currency: "USDT" } },
        {
          $group: {
            _id: null,
            debit: { $sum: { $cond: [{ $eq: ["$side", "DEBIT"] }, "$amount", 0] } },
            credit: { $sum: { $cond: [{ $eq: ["$side", "CREDIT"] }, "$amount", 0] } },
          },
        },
      ])
    : [undefined];

  const walletTotals = wallets[0];
  const walletToman = toDecimal(walletTotals?.totalToman);
  const walletUSDT = toDecimal(walletTotals?.totalUSDT);
  const usdtLedgerBalance = toDecimal(usdtLedgerLines?.credit).minus(
    toDecimal(usdtLedgerLines?.debit),
  );
  const tomanAccount = accountTotals.find(
    (item) => String(item._id) === String(tomanLiabilityAccount?._id),
  );
  const tomanLedgerBalance = toDecimal(tomanAccount?.credit).minus(
    toDecimal(tomanAccount?.debit),
  );

  const totalsByAccount = new Map(
    accountTotals.map((item) => [
      String(item._id),
      {
        debit: toDecimal(item.debit),
        credit: toDecimal(item.credit),
      },
    ]),
  );

  const trialBalance = trialResults[0];

  const totalDebit = toDecimal(trialBalance?.debit);
  const totalCredit = toDecimal(trialBalance?.credit);

  const accountReports = accounts.map((account) => {
    const totals = totalsByAccount.get(String(account._id));

    const debit = totals?.debit ?? new Decimal(0);
    const credit = totals?.credit ?? new Decimal(0);

    const debitMinusCredit = debit.minus(credit);

    let balanceSide: "DEBIT" | "CREDIT" | "ZERO" = "ZERO";

    if (debitMinusCredit.isPositive()) {
      balanceSide = "DEBIT";
    } else if (debitMinusCredit.isNegative()) {
      balanceSide = "CREDIT";
    }

    const balance = debitMinusCredit.abs();

    const normalBalanceAmount =
      account.normalBalance === "DEBIT"
        ? debitMinusCredit
        : debitMinusCredit.negated();

    return {
      accountId: String(account._id),
      code: account.code,
      name: account.name,
      type: account.type,
      currency: account.currency,
      normalBalance: account.normalBalance,
      isActive: account.isActive,

      totalDebitToman: formatAmount(debit),
      totalCreditToman: formatAmount(credit),

      balanceToman: formatAmount(balance),
      balanceSide,

      isNormalBalance:
        normalBalanceAmount.isZero() ||
        normalBalanceAmount.isPositive(),
    };
  });

  let totalAssets = new Decimal(0);
  let totalLiabilities = new Decimal(0);
  let totalEquity = new Decimal(0);
  let totalRevenue = new Decimal(0);
  let totalExpenses = new Decimal(0);

  for (const account of accountReports) {
    const balance = new Decimal(account.balanceToman);

    const debitBalance =
      account.balanceSide === "DEBIT"
        ? balance
        : account.balanceSide === "CREDIT"
          ? balance.negated()
          : new Decimal(0);

    const creditBalance = debitBalance.negated();

    switch (account.type) {
      case "ASSET":
        totalAssets = totalAssets.plus(debitBalance);
        break;

      case "LIABILITY":
        totalLiabilities = totalLiabilities.plus(creditBalance);
        break;

      case "EQUITY":
        totalEquity = totalEquity.plus(creditBalance);
        break;

      case "REVENUE":
        totalRevenue = totalRevenue.plus(creditBalance);
        break;

      case "EXPENSE":
        totalExpenses = totalExpenses.plus(debitBalance);
        break;
    }
  }

  const netProfit = totalRevenue.minus(totalExpenses);

  const finalEquity = totalEquity.plus(netProfit);

  const liabilitiesAndEquity = totalLiabilities.plus(finalEquity);

  const accountingEquationDifference = totalAssets.minus(
    liabilitiesAndEquity,
  );

  const netPositionStatus = totalAssets
    .minus(totalLiabilities)
    .isPositive()
    ? "POSITIVE"
    : totalAssets.minus(totalLiabilities).isNegative()
      ? "NEGATIVE"
      : "ZERO";

  return {
    trialBalance: {
      totalDebitToman: formatAmount(totalDebit),
      totalCreditToman: formatAmount(totalCredit),
      differenceToman: formatAmount(
        totalDebit.minus(totalCredit).abs(),
      ),
      isBalanced: totalDebit.equals(totalCredit),
    },

    financialPosition: {
      totalAssetsToman: formatAmount(totalAssets),

      totalLiabilitiesToman: formatAmount(totalLiabilities),

      registeredEquityToman: formatAmount(totalEquity),

      totalRevenueToman: formatAmount(totalRevenue),

      totalExpensesToman: formatAmount(totalExpenses),

      netProfitToman: formatAmount(netProfit),

      profitStatus: netProfit.isPositive()
        ? "PROFIT"
        : netProfit.isNegative()
          ? "LOSS"
          : "ZERO",

      finalEquityToman: formatAmount(finalEquity),

      liabilitiesAndEquityToman: formatAmount(
        liabilitiesAndEquity,
      ),

      accountingEquationDifferenceToman: formatAmount(
        accountingEquationDifference,
      ),

      accountingEquationBalanced:
        accountingEquationDifference.isZero(),

      netPositionToman: formatAmount(
        totalAssets.minus(totalLiabilities),
      ),

      netPositionStatus,
    },

    walletReconciliation: {
      walletCount: walletTotals?.walletCount ?? 0,
      totalWalletToman: formatAmount(walletToman),
      tomanLiabilityLedger: formatAmount(tomanLedgerBalance),
      tomanDifference: formatAmount(walletToman.minus(tomanLedgerBalance)),
      tomanMatched: walletToman.eq(tomanLedgerBalance),
      totalWalletUSDT: walletUSDT.toFixed(6),
      usdtLiabilityLedger: usdtLedgerBalance.toFixed(6),
      usdtDifference: walletUSDT.minus(usdtLedgerBalance).toFixed(6),
      usdtMatched: walletUSDT.eq(usdtLedgerBalance),
      isMatched: walletToman.eq(tomanLedgerBalance) && walletUSDT.eq(usdtLedgerBalance),
    },
    journalSummary: journalCounts.map((item) => ({
      sourceType: item._id,
      count: item.count,
      totalDebitToman: formatAmount(toDecimal(item.totalDebitToman)),
      totalCreditToman: formatAmount(toDecimal(item.totalCreditToman)),
    })),
    recentEntries: recentEntries.map((entry) => ({
      id: String(entry._id),
      sourceType: entry.sourceType,
      description: entry.description,
      totalDebitToman: String(entry.totalDebitToman),
      totalCreditToman: String(entry.totalCreditToman),
      createdAt: entry.createdAt,
    })),
    accounts: accountReports,
  };
}
