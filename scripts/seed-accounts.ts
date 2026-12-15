
import mongoose from "mongoose";
import dotenv from "dotenv";

import { Account } from "../src/models/account.model.js";

dotenv.config({
  path: ".env.loadtest",
  override: true,
});
const SYSTEM_ACCOUNTS = [
  {
    code: "1001",
    name: "دارایی تومانی شبیه‌سازی‌شده",
    type: "ASSET",
    currency: "TOMAN",
    normalBalance: "DEBIT",
  },
  {
  code: "1002",
  name: "دارایی تتری شبیه‌سازی‌شده",
  type: "ASSET",
  currency: "USDT",
  normalBalance: "DEBIT",
},
  {
    code: "2001",
    name: "بدهی تومانی به کاربران",
    type: "LIABILITY",
    currency: "TOMAN",
    normalBalance: "CREDIT",
  },
  {
    code: "2002",
    name: "بدهی تتری به کاربران",
    type: "LIABILITY",
    currency: "USDT",
    normalBalance: "CREDIT",
  },
  {
    code: "2003",
    name: "مالیات پرداختنی",
    type: "LIABILITY",
    currency: "TOMAN",
    normalBalance: "CREDIT",
  },
  {
  code: "3001",
  name: "سرمایه مالک",
  type: "EQUITY",
  currency: "TOMAN",
  normalBalance: "CREDIT",
},
  {
    code: "4001",
    name: "درآمد کارمزد",
    type: "REVENUE",
    currency: "TOMAN",
    normalBalance: "CREDIT",
  },
] as const;

async function seedAccounts(): Promise<void> {
  const mongoUri = process.env.MONGODB_URI;

  if (!mongoUri) {
    throw new Error("MONGODB_URI is missing");
  }

  if (process.env.CONFIRM_ACCOUNT_SEED !== "YES") {
    console.log("Account seeding cancelled.");
    console.log("Set CONFIRM_ACCOUNT_SEED=YES to execute.");
    return;
  }

  try {
   const dbName = process.env.MONGODB_DB_NAME;

if (dbName !== "usdt_exchange_loadtest") {
  throw new Error("Unsafe database. Load test database required.");
}

await mongoose.connect(mongoUri, {
  dbName,
});   

    for (const account of SYSTEM_ACCOUNTS) {
      await Account.findOneAndUpdate(
        { code: account.code },
        {
          $setOnInsert: {
            ...account,
            isSystem: true,
            isActive: true,
          },
        },
        {
          upsert: true,
          returnDocument: "after",
          runValidators: true,
          setDefaultsOnInsert: true,
        },
      );

      console.log(`Account ready: ${account.code}`);
    }

    console.log("System accounts seeded successfully.");
  } finally {
    await mongoose.disconnect();
  }
}

seedAccounts().catch((error: unknown) => {
  console.error("Account seeding failed:", error);
  process.exitCode = 1;
});
