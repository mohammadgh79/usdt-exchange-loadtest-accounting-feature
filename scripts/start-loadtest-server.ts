import dotenv from "dotenv";

const result = dotenv.config({
  path: ".env.loadtest",
  override: true,
});

if (result.error) {
  throw new Error(`Could not load .env.loadtest: ${result.error.message}`);
}

if (process.env.MONGODB_DB_NAME !== "usdt_exchange_loadtest") {
  throw new Error(
    "Unsafe load-test server configuration. MONGODB_DB_NAME must be usdt_exchange_loadtest.",
  );
}

if (Number(process.env.PORT) !== 3001) {
  throw new Error("Load-test server must use PORT=3001 in .env.loadtest.");
}

if (!process.env.MONGODB_URI || !process.env.JWT_SECRET || !process.env.REDIS_URL) {
  throw new Error(
    "MONGODB_URI, JWT_SECRET and REDIS_URL must be configured in .env.loadtest.",
  );
}

console.log("Starting API with the same .env.loadtest file used by the load-test runner.");

await import("../src/index.js");
