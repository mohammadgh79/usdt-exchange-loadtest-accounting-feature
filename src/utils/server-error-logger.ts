
import { createWriteStream } from "node:fs";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { finished } from "node:stream/promises";
import type { Request, Response } from "express";

const logDirectory = path.join(process.cwd(), "logs");
mkdirSync(logDirectory, { recursive: true });

const dateStamp = new Date().toISOString().slice(0, 10);
const logFilePath = path.join(logDirectory, `server-errors-${dateStamp}.jsonl`);
const logStream = createWriteStream(logFilePath, { flags: "a" });

logStream.on("error", (streamError) => {
  console.error("[SERVER_ERROR_LOG_WRITE_FAILED]", streamError);
});

function describeError(value: unknown, depth = 0): Record<string, unknown> {
  if (depth > 4) {
    return { note: "Maximum error-cause depth reached" };
  }

  if (value instanceof Error) {
    const errorWithMongoFields = value as Error & {
      code?: string | number;
      codeName?: string;
      errmsg?: string;
      errorLabels?: string[];
      labels?: string[];
      cause?: unknown;
      hasErrorLabel?: (label: string) => boolean;
    };

    let detectedLabels =
      errorWithMongoFields.errorLabels ?? errorWithMongoFields.labels;

    if (
      !detectedLabels &&
      typeof errorWithMongoFields.hasErrorLabel === "function"
    ) {
      detectedLabels = [
        "TransientTransactionError",
        "UnknownTransactionCommitResult",
        "RetryableWriteError",
      ].filter((label) =>
        errorWithMongoFields.hasErrorLabel?.(label),
      );
    }

    return {
      name: value.name,
      message: value.message,
      stack: value.stack,
      code: errorWithMongoFields.code,
      codeName: errorWithMongoFields.codeName,
      errmsg: errorWithMongoFields.errmsg,
      errorLabels: detectedLabels,
      cause: errorWithMongoFields.cause
        ? describeError(errorWithMongoFields.cause, depth + 1)
        : undefined,
    };
  }

  if (typeof value === "object" && value !== null) {
    const candidate = value as Record<string, unknown>;

    return {
      name: candidate.name,
      message: candidate.message,
      code: candidate.code,
      codeName: candidate.codeName,
      errmsg: candidate.errmsg,
      errorLabels: candidate.errorLabels ?? candidate.labels,
      details: Object.fromEntries(
        Object.entries(candidate).filter(([key]) =>
          [
            "name",
            "message",
            "code",
            "codeName",
            "errmsg",
            "errorLabels",
            "labels",
          ].includes(key),
        ),
      ),
    };
  }

  return {
    name: "NonErrorThrown",
    message: String(value),
  };
}

export function logServerError(
  error: unknown,
  req: Request,
  res: Response,
  statusCode: number,
): void {
  const authenticatedRequest = req as Request & {
    user?: { id?: string };
  };

  const record = {
    timestamp: new Date().toISOString(),
    level: "error",
    requestId: res.locals.requestId ?? null,
    method: req.method,
    path: req.originalUrl,
    statusCode,
    durationMs:
      typeof res.locals.requestStartedAt === "number"
        ? Date.now() - res.locals.requestStartedAt
        : undefined,
    userId: authenticatedRequest.user?.id ?? null,
    processId: process.pid,
    database: process.env.MONGODB_DB_NAME ?? "default",
    error: describeError(error),
  };

  const line = `${JSON.stringify(record)}\n`;

  logStream.write(line);
  console.error("[SERVER_ERROR]", line.trim());
}

export const closeServerErrorLogger = async (): Promise<void> => {
  if (logStream.closed) {
    return;
  }

  logStream.end();
  await finished(logStream);
};

export const serverErrorLogPath = logFilePath;
