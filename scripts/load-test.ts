
import mongoose from "mongoose";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";

import { User } from "../src/models/user.model.js";

dotenv.config({
  path: ".env.loadtest",
  override: true,
});

const DB_NAME = "usdt_exchange_loadtest";
const PORT = Number(process.env.PORT) || 3001;
const BASE_URL =
  process.env.LOADTEST_BASE_URL || `http://127.0.0.1:${PORT}`;

const CONCURRENCY = 10;
const EMAIL_PATTERN = /^loadtest-user-\d{4}@example\.test$/;

interface TestResult {
  status: number | string;
  success: boolean;
  duration: number;
  error?: string;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;

  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.ceil((p / 100) * sorted.length) - 1;

  return sorted[Math.max(0, index)];
}

async function runPhase(
  phase: "buy" | "withdraw",
  count: number,
  users: Array<{ id: string; token: string }>,
): Promise<void> {
  console.log(`\nStarting ${phase.toUpperCase()} test`);
  console.log({ count, concurrency: CONCURRENCY });

  let nextIndex = 0;

  const results: TestResult[] = [];
  const failures: string[] = [];

  const startedAt = Date.now();

  async function worker(): Promise<void> {
    while (true) {
      const index = nextIndex++;

      if (index >= count) return;

      const user = users[index % users.length];
      const idempotencyKey = `${phase}-${randomUUID()}`;

      const body =
        phase === "buy"
          ? {
              amount: "1",
              idempotencyKey,
            }
          : {
              amountToman: "100000",
              idempotencyKey,
            };

      const requestStarted = Date.now();

      try {
        const response = await fetch(`${BASE_URL}/${phase}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${user.token}`,
          },
          body: JSON.stringify(body),
        });

        const responseText = await response.text();

        let responseData: { success?: boolean } = {};

        try {
          responseData = JSON.parse(responseText);
        } catch {
          // Response was not valid JSON.
        }

        const success =
          response.status === 201 &&
          responseData.success === true;

        results.push({
          status: response.status,
          success,
          duration: Date.now() - requestStarted,
        });

        if (!success && failures.length < 10) {
          failures.push(
            `Request ${index + 1}: HTTP ${response.status} - ${responseText.slice(0, 300)}`,
          );
        }
      } catch (error) {
        results.push({
          status: "NETWORK_ERROR",
          success: false,
          duration: Date.now() - requestStarted,
        });

        if (failures.length < 10) {
          failures.push(
            `Request ${index + 1}: ${String(error)}`,
          );
        }
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(CONCURRENCY, count) },
    () => worker(),
  );

  await Promise.all(workers);

  const totalDuration = Date.now() - startedAt;
  const successful = results.filter((r) => r.success);
  const failed = results.filter((r) => !r.success);
  const durations = results.map((r) => r.duration);

  const statusCounts: Record<string, number> = {};

  for (const result of results) {
    const key = String(result.status);
    statusCounts[key] = (statusCounts[key] || 0) + 1;
  }

  console.log(`\n${phase.toUpperCase()} RESULTS`);

  console.log({
    attempted: results.length,
    successful: successful.length,
    failed: failed.length,
    successRate:
      results.length === 0
        ? "0%"
        : `${((successful.length / results.length) * 100).toFixed(2)}%`,
    durationSeconds: (totalDuration / 1000).toFixed(2),
    requestsPerSecond:
      (results.length / (totalDuration / 1000)).toFixed(2),
    averageLatencyMs:
      durations.length === 0
        ? 0
        : Math.round(
            durations.reduce((sum, value) => sum + value, 0) /
              durations.length,
          ),
    p95LatencyMs: percentile(durations, 95),
    p99LatencyMs: percentile(durations, 99),
    statusCounts,
  });

  if (failures.length > 0) {
    console.log("\nFirst failures:");
    failures.forEach((failure) => console.log(failure));
  }
}

async function main(): Promise<void> {
  const count = Number(process.argv[2] || "100");
  const selectedPhase = process.argv[3] || "all";

  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > 10000
  ) {
    throw new Error("Request count must be between 1 and 10000.");
  }

  if (!["buy", "withdraw", "all"].includes(selectedPhase)) {
    throw new Error("Phase must be buy, withdraw, or all.");
  }

  if (process.env.MONGODB_DB_NAME !== DB_NAME) {
    throw new Error("Unsafe database. Load test database required.");
  }

  const mongoUri = process.env.MONGODB_URI;
  const jwtSecret = process.env.JWT_SECRET;

  if (!mongoUri || !jwtSecret) {
    throw new Error("MONGODB_URI or JWT_SECRET is missing.");
  }

  if (!process.env.REDIS_URL) {
    throw new Error("REDIS_URL is missing.");
  }

  try {
    await mongoose.connect(mongoUri, {
      dbName: DB_NAME,
    });

    console.log("Connected database:", mongoose.connection.name);

    const dbName = mongoose.connection.name;

    if (dbName !== DB_NAME) {
      throw new Error("Connected to an unexpected database.");
    }

    const dbUsers = await User.find({
      email: EMAIL_PATTERN,
      role: "user",
    })
      .select("_id email")
      .sort({ email: 1 })
      .lean();

    if (dbUsers.length !== 100) {
      throw new Error(
        `Expected 100 load-test users, found ${dbUsers.length}.`,
      );
    }

    const users = dbUsers.map((user) => ({
      id: user._id.toString(),
      token: jwt.sign(
        { id: user._id.toString() },
        jwtSecret,
        { expiresIn: "7d" },
      ),
    }));

    console.log(`Prepared ${users.length} authenticated users.`);
    console.log("API:", BASE_URL);

    const healthCheck = await fetch(`${BASE_URL}/price`);

    if (!healthCheck.ok) {
      throw new Error(
        `API health check failed: HTTP ${healthCheck.status}`,
      );
    }

    console.log("API health check: OK");

    if (selectedPhase === "buy" || selectedPhase === "all") {
      await runPhase("buy", count, users);
    }

    if (selectedPhase === "withdraw" || selectedPhase === "all") {
      await runPhase("withdraw", count, users);
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("Load test failed:", error);
  process.exitCode = 1;
});
