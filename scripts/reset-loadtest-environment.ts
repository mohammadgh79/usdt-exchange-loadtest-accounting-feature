import mongoose, { Types } from "mongoose";
import dotenv from "dotenv";
import { Decimal } from "decimal.js";

import { User } from "../src/models/user.model.js";
import { Wallet } from "../src/models/wallet.model.js";
import { Transaction } from "../src/models/transaction.model.js";
import { Order } from "../src/models/order.model.js";
import { Deposit } from "../src/models/deposit.model.js";
import { Withdraw } from "../src/models/withdraw.model.js";
import { Account } from "../src/models/account.model.js";
import { JournalEntry } from "../src/models/journal-entry.model.js";
import { JournalLine } from "../src/models/journal-line.model.js";

dotenv.config({ path: ".env.loadtest", override: true });

const DB_NAME = "usdt_exchange_loadtest";
const USER_COUNT = 100;
const INITIAL_TOMAN_PER_USER = new Decimal("20000000");
const EMAIL_PATTERN = /^loadtest-user-\d{4}@example\.test$/;

async function main(): Promise<void> {
  const mongoUri = process.env.MONGODB_URI;

  if (!mongoUri) throw new Error("MONGODB_URI is missing in .env.loadtest");
  if (process.env.MONGODB_DB_NAME !== DB_NAME) {
    throw new Error(`Unsafe database. Expected ${DB_NAME}.`);
  }

  await mongoose.connect(mongoUri, { dbName: DB_NAME });

  try {
    if (mongoose.connection.name !== DB_NAME) {
      throw new Error("Connected to an unexpected database.");
    }

    const users = await User.find({ email: { $regex: EMAIL_PATTERN } })
      .select("_id email")
      .lean();

    if (users.length !== USER_COUNT) {
      throw new Error(`Expected exactly ${USER_COUNT} load-test users; found ${users.length}.`);
    }

    const expectedEmails = new Set(
      Array.from({ length: USER_COUNT }, (_, index) =>
        `loadtest-user-${String(index + 1).padStart(4, "0")}@example.test`,
      ),
    );
    const actualEmails = new Set(users.map((user) => user.email));
    if (
      actualEmails.size !== USER_COUNT ||
      [...expectedEmails].some((email) => !actualEmails.has(email))
    ) {
      throw new Error("Load-test user set is incomplete or contains unexpected email addresses.");
    }

    const userIds = users.map((user) => user._id);
    const userIdStrings = new Set(userIds.map((id) => id.toString()));

    const [totalUserCount, wallets, transactions, orders, deposits, withdrawals, allJournalEntries, allJournalLines] = await Promise.all([
      User.countDocuments({}),
      Wallet.find({}).select("_id userId amountToman amountUSDT").lean(),
      Transaction.find({}).select("_id userId").lean(),
      Order.find({}).select("_id userId").lean(),
      Deposit.find({}).select("_id userId").lean(),
      Withdraw.find({}).select("_id userId").lean(),
      JournalEntry.find({}).select("_id transactionId sourceType").lean(),
      JournalLine.find({}).select("_id entryId").lean(),
    ]);

    if (totalUserCount !== USER_COUNT) {
      throw new Error(`Expected only ${USER_COUNT} users in the dedicated load-test database; found ${totalUserCount}.`);
    }

    if (wallets.length !== USER_COUNT || wallets.some((wallet) => !userIdStrings.has(wallet.userId.toString()))) {
      throw new Error("Wallet collection must contain exactly one wallet for each load-test user and no other wallets.");
    }

    const hasOnlyTestUsers = (documents: Array<{ userId: Types.ObjectId }>) =>
      documents.every((document) => userIdStrings.has(document.userId.toString()));

    if (
      !hasOnlyTestUsers(transactions) ||
      !hasOnlyTestUsers(orders) ||
      !hasOnlyTestUsers(deposits) ||
      !hasOnlyTestUsers(withdrawals)
    ) {
      throw new Error("Found transaction-related documents belonging to users outside the load-test set.");
    }

    const transactionIds = new Set(transactions.map((transaction) => transaction._id.toString()));
    const validJournalEntries = allJournalEntries.filter((entry) =>
      entry.sourceType === "OPENING_BALANCE" ||
      (entry.transactionId && transactionIds.has(entry.transactionId.toString())),
    );

    if (validJournalEntries.length !== allJournalEntries.length) {
      throw new Error("Found journal entries not linked to load-test transactions or the load-test opening balance.");
    }

    const journalEntryIds = new Set(validJournalEntries.map((entry) => entry._id.toString()));
    if (allJournalLines.some((line) => !journalEntryIds.has(line.entryId.toString()))) {
      throw new Error("Found journal lines that do not belong to the journal entries selected for reset.");
    }

    const accountCodes = ["1001", "2001"];
    const accounts = await Account.find({ code: { $in: accountCodes }, isActive: true }).lean();
    const accountMap = new Map(accounts.map((account) => [account.code, account]));
    const assetAccount = accountMap.get("1001");
    const liabilityAccount = accountMap.get("2001");

    if (
      !assetAccount || assetAccount.type !== "ASSET" || assetAccount.currency !== "TOMAN" || assetAccount.normalBalance !== "DEBIT" ||
      !liabilityAccount || liabilityAccount.type !== "LIABILITY" || liabilityAccount.currency !== "TOMAN" || liabilityAccount.normalBalance !== "CREDIT"
    ) {
      throw new Error("Required active Toman accounts 1001 and 2001 are missing or incorrectly configured.");
    }

    const totalInitialToman = INITIAL_TOMAN_PER_USER.mul(USER_COUNT);
    if (!totalInitialToman.isInteger() || !totalInitialToman.isPositive()) {
      throw new Error("Configured initial Toman balance is invalid.");
    }

    const plan = {
      database: mongoose.connection.name,
      users: users.length,
      walletsToReset: wallets.length,
      transactionsToDelete: transactions.length,
      ordersToDelete: orders.length,
      depositsToDelete: deposits.length,
      withdrawalsToDelete: withdrawals.length,
      journalEntriesToDelete: allJournalEntries.length,
      journalLinesToDelete: allJournalLines.length,
      initialTomanPerUser: INITIAL_TOMAN_PER_USER.toFixed(0),
      totalInitialToman: totalInitialToman.toFixed(0),
      initialUSDTPerUser: "0",
    };

    console.log("LOAD-TEST RESET PLAN");
    console.log(JSON.stringify(plan, null, 2));

    if (process.env.CONFIRM_LOADTEST_RESET !== "YES") {
      console.log("DRY RUN ONLY. No data was changed.");
      console.log("Set CONFIRM_LOADTEST_RESET=YES in .env.loadtest to execute this reset.");
      return;
    }

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const scopedUserIds = { $in: userIds };

        await Transaction.deleteMany({ userId: scopedUserIds }, { session });
        await Order.deleteMany({ userId: scopedUserIds }, { session });
        await Deposit.deleteMany({ userId: scopedUserIds }, { session });
        await Withdraw.deleteMany({ userId: scopedUserIds }, { session });

        await JournalLine.deleteMany({ entryId: { $in: validJournalEntries.map((entry) => entry._id) } }, { session });
        await JournalEntry.deleteMany({ _id: { $in: validJournalEntries.map((entry) => entry._id) } }, { session });

        const walletUpdate = await Wallet.updateMany(
          { userId: scopedUserIds },
          {
            $set: {
              amountToman: Types.Decimal128.fromString(INITIAL_TOMAN_PER_USER.toFixed(0)),
              amountUSDT: Types.Decimal128.fromString("0"),
            },
          },
          { session },
        );

        if (walletUpdate.matchedCount !== USER_COUNT) {
          throw new Error(`Expected to match ${USER_COUNT} wallets; matched ${walletUpdate.matchedCount}.`);
        }

        const openingEntry = new JournalEntry({
          sourceType: "OPENING_BALANCE",
          description: "Load test reset opening balances",
          totalDebitToman: Types.Decimal128.fromString(totalInitialToman.toFixed(0)),
          totalCreditToman: Types.Decimal128.fromString(totalInitialToman.toFixed(0)),
        });
        await openingEntry.save({ session });

        await JournalLine.insertMany(
          [
            {
              entryId: openingEntry._id,
              accountId: assetAccount._id,
              side: "DEBIT",
              currency: "TOMAN",
              amount: Types.Decimal128.fromString(totalInitialToman.toFixed(0)),
              baseAmountToman: Types.Decimal128.fromString(totalInitialToman.toFixed(0)),
            },
            {
              entryId: openingEntry._id,
              accountId: liabilityAccount._id,
              side: "CREDIT",
              currency: "TOMAN",
              amount: Types.Decimal128.fromString(totalInitialToman.toFixed(0)),
              baseAmountToman: Types.Decimal128.fromString(totalInitialToman.toFixed(0)),
            },
          ],
          { session },
        );
      });
    } finally {
      await session.endSession();
    }

    console.log("RESET COMPLETED. All 100 wallets now have 20,000,000 Toman and 0 USDT.");
    console.log("A balanced opening journal entry was created in the same database transaction.");
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("Load-test reset failed:", error);
  process.exitCode = 1;
});
