
import dotenv from "dotenv";
import mongoose from "mongoose";

import { User } from "../src/models/user.model.js";

dotenv.config({
  path: ".env.loadtest",
  override: true,
});

async function main(): Promise<void> {
  const mongoUri = process.env.MONGODB_URI;

  if (!mongoUri) {
    throw new Error("MONGODB_URI is missing.");
  }

  await mongoose.connect(mongoUri, {
    dbName: "usdt_exchange_loadtest",
  });

  try {
    console.log("Database:", mongoose.connection.name);

    const duplicates = await User.aggregate([
      {
        $match: {
          email: /^loadtest-user-\d{4}@example\.test$/,
        },
      },
      {
        $group: {
          _id: "$email",
          count: { $sum: 1 },
          ids: { $push: "$_id" },
        },
      },
      {
        $match: {
          count: { $gt: 1 },
        },
      },
      {
        $sort: { _id: 1 },
      },
    ]);

    const totalUsers = await User.countDocuments({
      email: /^loadtest-user-\d{4}@example\.test$/,
    });

    console.log(
      JSON.stringify(
        {
          totalUsers,
          duplicateEmailGroups: duplicates.length,
          duplicates,
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("Duplicate check failed:", error);
  process.exitCode = 1;
});

