
import "dotenv/config";
import express from "express";
import cors from "cors";
import path from "path";
import { randomUUID } from "node:crypto";
import helmet from "helmet";

import { connectDB, disconnectDB } from "./config/db.js";
import { connectRedis, disconnectRedis } from "./config/redis.js";

import authRoutes from "./routes/auth.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import tradeRoutes from "./routes/trade.routes.js";

import { errorHandler } from "./middlewares/error.middleware.js";
import { closeServerErrorLogger } from "./utils/server-error-logger.js";

const app = express();
const PORT = Number(process.env.PORT) || 3000;

let server: ReturnType<typeof app.listen> | undefined;
let isShuttingDown = false;

app.use(
  helmet({
    contentSecurityPolicy: false,
  }),
);

const allowedOrigins = (process.env.CORS_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      return callback(null, false);
    },
  }),
);

// Attach a correlation ID before body parsing.
app.use((req, res, next) => {
  res.locals.requestId = randomUUID();
  res.locals.requestStartedAt = Date.now();

  res.setHeader("X-Request-ID", res.locals.requestId);

  next();
});

app.use(express.json({ limit: "100kb" }));

app.use(express.static(path.join(process.cwd(), "public")));

app.use((req, res, next) => {
  console.log(`${req.method} ${req.path}`);
  next();
});

app.use("/auth", authRoutes);
app.use("/admin", adminRoutes);
app.use("/", tradeRoutes);

app.use(errorHandler);

const shutdown = async (signal: string): Promise<void> => {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;

  console.log(`${signal} received. Starting graceful shutdown...`);

  if (server) {
    try {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      });

      console.log("HTTP server closed successfully");
    } catch (error) {
      console.error("HTTP server shutdown failed:", error);
      process.exitCode = 1;
    }
  }

  const cleanupResults = await Promise.allSettled([
    disconnectRedis(),
    disconnectDB(),
    closeServerErrorLogger(),
  ]);

  for (const result of cleanupResults) {
    if (result.status === "rejected") {
      console.error("Shutdown cleanup failed:", result.reason);
      process.exitCode = 1;
    }
  }

  if (process.exitCode !== 1) {
    console.log("Graceful shutdown completed successfully");
  }
};

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

const startServer = async (): Promise<void> => {
  try {
    await connectDB();
    await connectRedis();

    server = app.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error("Application startup failed:", error);

    const cleanupResults = await Promise.allSettled([
      disconnectRedis(),
      disconnectDB(),
      closeServerErrorLogger(),
    ]);

    for (const result of cleanupResults) {
      if (result.status === "rejected") {
        console.error("Startup cleanup failed:", result.reason);
      }
    }

    process.exitCode = 1;
  }
};

void startServer();
