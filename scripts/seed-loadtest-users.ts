
import mongoose, { Types } from "mongoose";
import dotenv from "dotenv";
import { randomBytes } from "node:crypto";

import { User } from "../src/models/user.model.js";
import { Wallet } from "../src/models/wallet.model.js";

dotenv.config({
  path: ".env.loadtest",
  override: true,
});

const USER_COUNT = 100;
const INITIAL_TOMAN_BALANCE = "20000000";
const EMAIL_PREFIX = "loadtest-user";

async function seedLoadTestUsers(): Promise<void> {
  const mongoUri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB_NAME;

  if (!mongoUri) {
    throw new Error("MONGODB_URI is missing");
  }

  if (dbName !== "usdt_exchange_loadtest") {
    throw new Error("Unsafe database. Load test database required.");
  }

  if (process.env.CONFIRM_LOADTEST_SEED !== "YES") {
    console.log("Seeding cancelled.");
    console.log("Set CONFIRM_LOADTEST_SEED=YES to execute.");
    return;
  }

  try {
    await mongoose.connect(mongoUri, { dbName });

    console.log("Connected database:", mongoose.connection.name);

    let createdUsers = 0;
    let createdWallets = 0;
    let existingUsers = 0;
    let existingWallets = 0;

    for (let i = 1; i <= USER_COUNT; i++) {
      const suffix = String(i).padStart(4, "0");
      const email = `${EMAIL_PREFIX}-${suffix}@example.test`;

      let user = await User.findOne({ email });

      if (!user) {
        user = new User({
          name: `Load Test User ${suffix}`,
          email,
          password: randomBytes(32).toString("hex"),
          role: "user",
          permissions: [],
        });

        await user.save();
        createdUsers++;
      } else {
        existingUsers++;
      }

      const existingWallet = await Wallet.findOne({
        userId: user._id,
      });

      if (!existingWallet) {
        const wallet = new Wallet({
          userId: user._id,
          amountToman: Types.Decimal128.fromString(
            INITIAL_TOMAN_BALANCE,
          ),
          amountUSDT: Types.Decimal128.fromString("0"),
          transactions: [],
        });

        await wallet.save();
        createdWallets++;
      } else {
        existingWallets++;
      }

      if (i % 10 === 0) {
        console.log(`Processed ${i}/${USER_COUNT} users`);
      }
    }

    console.log("\nLoad test users prepared.");
    console.log({
      createdUsers,
      existingUsers,
      createdWallets,
      existingWallets,
      totalUsers: USER_COUNT,
      initialBalancePerNewWallet: INITIAL_TOMAN_BALANCE,
    });
  } finally {
    await mongoose.disconnect();
  }
}

seedLoadTestUsers().catch((error: unknown) => {
  console.error("Load test seeding failed:", error);
  process.exitCode = 1;
});
