
import mongoose from "mongoose";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { once } from "node:events";

import { User } from "../src/models/user.model.js";

dotenv.config({
  path: ".env.loadtest",
  override: true,
});

const DB_NAME = "usdt_exchange_loadtest";
const PORT = Number(process.env.PORT) || 3001;
const BASE_URL =
  process.env.LOADTEST_BASE_URL || `http://127.0.0.1:${PORT}`;

const BUY_AMOUNT = process.env.LOADTEST_BUY_AMOUNT || "2";
const WITHDRAW_AMOUNT =
  process.env.LOADTEST_WITHDRAW_AMOUNT || "200000";

const DEFAULT_CONCURRENCY = 20;
const MAX_CONCURRENCY = 10000;

const EMAIL_PATTERN = /^loadtest-user-\d{4}@example\.test$/;

type Phase = "buy" | "withdraw";

interface TestUser {
  id: string;
  email: string;
  token: string;
}

interface TestResult {
  phase: Phase;
  index: number;
  userId: string;
  userEmail: string;
  idempotencyKey: string;
  requestStartedAt: string;
  status: number | string;
  requestId?: string;
  success: boolean;
  durationMs: number;
  error?: string;
}

interface PhaseSummary {
  phase: string;
  attempted: number;
  successful: number;
  failed: number;
  concurrency: number;
  durationSeconds: number;
  requestsPerSecond: number;
  averageLatencyMs: number;
  p95LatencyMs: number;
  p99LatencyMs: number;
  statusCounts: Record<string, number>;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;

  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.ceil((p / 100) * sorted.length) - 1;

  return sorted[Math.max(0, index)];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeLog(
  stream: ReturnType<typeof createWriteStream>,
  result: TestResult,
): Promise<void> {
  const canContinue = stream.write(`${JSON.stringify(result)}\n`);

  if (!canContinue) {
    await once(stream, "drain");
  }
}

async function runPhase(
  phase: Phase,
  count: number,
  concurrency: number,
  users: TestUser[],
  startAt: number,
  stream: ReturnType<typeof createWriteStream>,
  errors: string[],
): Promise<PhaseSummary> {
  await sleep(Math.max(0, startAt - Date.now()));

  console.log(
    `${phase.toUpperCase()} started: ${count} requests | concurrency: ${concurrency}`,
  );

  const startedAt = Date.now();
  const durations: number[] = [];
  const statusCounts: Record<string, number> = {};

  let successful = 0;
  let failed = 0;
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (true) {
      const index = nextIndex++;

      if (index >= count) {
        return;
      }

      const user = users[index % users.length];
      const idempotencyKey = `${phase}-${randomUUID()}`;
      const requestStartedAt = new Date().toISOString();

      const body =
        phase === "buy"
          ? { amount: BUY_AMOUNT, idempotencyKey }
          : { amountToman: WITHDRAW_AMOUNT, idempotencyKey };

      const requestStarted = Date.now();

      let result: TestResult;

      try {
        const response = await fetch(`${BASE_URL}/${phase}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${user.token}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(120000),
        });

        const responseText = await response.text();

        let responseData: { success?: boolean } = {};

        try {
          responseData = JSON.parse(responseText);
        } catch {
          // Non-JSON response.
        }

        const success =
          response.status === 201 &&
          responseData.success === true;

        result = {
          phase,
          index: index + 1,
          userId: user.id,
          userEmail: user.email,
          idempotencyKey,
          requestStartedAt,
          status: response.status,
          ...(response.headers.get("x-request-id")
            ? { requestId: response.headers.get("x-request-id")! }
            : {}),
          success,
          durationMs: Date.now() - requestStarted,
          ...(!success
            ? { error: responseText.slice(0, 500) }
            : {}),
        };
      } catch (error) {
        result = {
          phase,
          index: index + 1,
          userId: user.id,
          userEmail: user.email,
          idempotencyKey,
          requestStartedAt,
          status: "NETWORK_ERROR",
          success: false,
          durationMs: Date.now() - requestStarted,
          error: String(error),
        };
      }

      durations.push(result.durationMs);

      const statusKey = String(result.status);
      statusCounts[statusKey] =
        (statusCounts[statusKey] || 0) + 1;

      if (result.success) {
        successful++;
      } else {
        failed++;

        if (errors.length < 200) {
          errors.push(
            [
              `${phase} #${index + 1}`,
              `userId=${user.id}`,
              `email=${user.email}`,
              `idempotencyKey=${idempotencyKey}`,
              `startedAt=${requestStartedAt}`,
              `status=${result.status}`,
              ...(result.requestId ? [`requestId=${result.requestId}`] : []),
              `durationMs=${result.durationMs}`,
              `error=${result.error || "Unknown error"}`,
            ].join(" | "),
          );
        }
      }

      await writeLog(stream, result);
    }
  }

  const workerCount = Math.min(count, concurrency);

  await Promise.all(
    Array.from({ length: workerCount }, () => worker()),
  );

  const durationMs = Date.now() - startedAt;
  const durationSeconds = durationMs / 1000;

  return {
    phase,
    attempted: count,
    successful,
    failed,
    concurrency: workerCount,
    durationSeconds: Number(durationSeconds.toFixed(2)),
    requestsPerSecond: Number(
      (count / Math.max(durationSeconds, 0.001)).toFixed(2),
    ),
    averageLatencyMs: Math.round(
      durations.reduce((sum, value) => sum + value, 0) /
        Math.max(durations.length, 1),
    ),
    p95LatencyMs: percentile(durations, 95),
    p99LatencyMs: percentile(durations, 99),
    statusCounts,
  };
}

async function main(): Promise<void> {
  const count = Number(process.argv[2] || "10000");
  const selectedPhase = process.argv[3] || "all";
  const concurrency = Number(
    process.argv[4] || DEFAULT_CONCURRENCY,
  );

  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > 10000
  ) {
    throw new Error("Request count must be between 1 and 10000.");
  }

  if (!["buy", "withdraw", "all"].includes(selectedPhase)) {
    throw new Error("Phase must be buy, withdraw or all.");
  }

  if (
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > MAX_CONCURRENCY
  ) {
    throw new Error(
      `Concurrency must be between 1 and ${MAX_CONCURRENCY}.`,
    );
  }

  if (
    selectedPhase === "all" &&
    count === 10000 &&
    process.env.CONFIRM_20K_LOADTEST !== "YES"
  ) {
    throw new Error(
      "Set CONFIRM_20K_LOADTEST=YES before running 20,000 requests.",
    );
  }

  if (process.env.MONGODB_DB_NAME !== DB_NAME) {
    throw new Error("Unsafe database. Load-test database required.");
  }

  const mongoUri = process.env.MONGODB_URI;
  const jwtSecret = process.env.JWT_SECRET;

  if (!mongoUri || !jwtSecret || !process.env.REDIS_URL) {
    throw new Error(
      "MongoDB, JWT_SECRET or Redis configuration missing.",
    );
  }

  const apiUrl = new URL(BASE_URL);

  if (
    !["127.0.0.1", "localhost"].includes(apiUrl.hostname) ||
    apiUrl.port !== "3001"
  ) {
    throw new Error("Load test API must use localhost port 3001.");
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const reportDir = `reports/load-tests/${timestamp}`;

  await mkdir(reportDir, { recursive: true });

  const stream = createWriteStream(
    `${reportDir}/requests.jsonl`,
    { flags: "a" },
  );

  const errors: string[] = [];

  try {
    await mongoose.connect(mongoUri, { dbName: DB_NAME });

    if (mongoose.connection.name !== DB_NAME) {
      throw new Error("Connected to an unexpected database.");
    }

    console.log("Database:", mongoose.connection.name);

    const dbUsers = await User.find({
      email: EMAIL_PATTERN,
      role: "user",
    })
      .select("_id email")
      .sort({ email: 1 })
      .lean();

    if (dbUsers.length !== 100) {
      throw new Error(
        `Expected 100 users, found ${dbUsers.length}.`,
      );
    }

    const users: TestUser[] = dbUsers.map((user) => ({
      id: user._id.toString(),
      email: user.email,
      token: jwt.sign(
        { id: user._id.toString() },
        jwtSecret,
        { expiresIn: "7d" },
      ),
    }));

    const health = await fetch(`${BASE_URL}/price`);

    if (!health.ok) {
      throw new Error(`API health check failed: ${health.status}`);
    }

    // Validate that the API process uses the same database and JWT secret
    // as this runner before sending any load to the transaction endpoints.
    const authPreflight = await fetch(`${BASE_URL}/wallet`, {
      headers: { Authorization: `Bearer ${users[0].token}` },
      signal: AbortSignal.timeout(10000),
    });
    const authPreflightBody = await authPreflight.text();
    if (!authPreflight.ok) {
      throw new Error(
        `AUTH PREFLIGHT FAILED (${authPreflight.status}). API did not recognize the test user. ` +
        `No load was sent. Check that the server was restarted with the same .env.loadtest ` +
        `JWT_SECRET and MONGODB_DB_NAME. Response: ${authPreflightBody.slice(0, 300)}`,
      );
    }
    let preflightWallet: { userId?: string } = {};
    try {
      preflightWallet = JSON.parse(authPreflightBody);
    } catch {
      throw new Error("AUTH PREFLIGHT FAILED: /wallet returned invalid JSON. No load was sent.");
    }
    if (String(preflightWallet.userId) !== users[0].id) {
      throw new Error(
        `AUTH PREFLIGHT FAILED: token user ${users[0].id} did not match API wallet user ` +
        `${String(preflightWallet.userId)}. No load was sent.`,
      );
    }
    console.log("Authentication preflight: PASSED (API and runner recognize the same test user).");

    console.log("API:", BASE_URL);
    console.log("Users:", users.length);
    console.log("BUY amount:", BUY_AMOUNT);
    console.log("WITHDRAW amount:", WITHDRAW_AMOUNT);
    console.log("Concurrency per phase:", concurrency);
    console.log("Report:", reportDir);

    const config = {
      database: DB_NAME,
      api: BASE_URL,
      countPerPhase: count,
      totalRequests:
        selectedPhase === "all" ? count * 2 : count,
      concurrencyPerPhase: concurrency,
      totalMaximumConcurrency:
        selectedPhase === "all"
          ? concurrency * 2
          : concurrency,
      buyAmount: BUY_AMOUNT,
      withdrawAmount: WITHDRAW_AMOUNT,
      users: users.length,
      startedAt: new Date().toISOString(),
    };

    await writeFile(
      `${reportDir}/config.json`,
      JSON.stringify(config, null, 2),
    );

    const startAt = Date.now() + 5000;
    const overallStarted = Date.now();

    let phaseResults: PhaseSummary[] = [];

    if (selectedPhase === "all") {
      phaseResults = await Promise.all([
        runPhase(
          "buy",
          count,
          concurrency,
          users,
          startAt,
          stream,
          errors,
        ),
        runPhase(
          "withdraw",
          count,
          concurrency,
          users,
          startAt,
          stream,
          errors,
        ),
      ]);
    } else {
      phaseResults = [
        await runPhase(
          selectedPhase as Phase,
          count,
          concurrency,
          users,
          startAt,
          stream,
          errors,
        ),
      ];
    }

    await new Promise<void>((resolve, reject) => {
      stream.once("error", reject);
      stream.end(resolve);
    });

    const totalDuration = Date.now() - overallStarted;

    const totalAttempted = phaseResults.reduce(
      (sum, item) => sum + item.attempted,
      0,
    );

    const totalSuccessful = phaseResults.reduce(
      (sum, item) => sum + item.successful,
      0,
    );

    const summary = {
      completedAt: new Date().toISOString(),
      totalAttempted,
      totalSuccessful,
      totalFailed: totalAttempted - totalSuccessful,
      successRate:
        totalAttempted > 0
          ? Number(
              ((totalSuccessful / totalAttempted) * 100).toFixed(2),
            )
          : 0,
      totalDurationSeconds: Number(
        (totalDuration / 1000).toFixed(2),
      ),
      overallRequestsPerSecond: Number(
        (totalAttempted / (totalDuration / 1000)).toFixed(2),
      ),
      phases: phaseResults,
      errorSamples: errors,
    };

    await writeFile(
      `${reportDir}/summary.json`,
      JSON.stringify(summary, null, 2),
    );

    await writeFile(
      `${reportDir}/errors.log`,
      errors.join("\n") || "No errors recorded.",
    );

    console.log("\nLOAD TEST SUMMARY");
    console.log(JSON.stringify(summary, null, 2));
    console.log("\nReports saved in:", reportDir);
  } finally {
    if (!stream.closed) {
      stream.end();
    }

    await mongoose.disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("Load test failed:", error);
  process.exitCode = 1;
});
