
import type { Request, Response, NextFunction } from "express";
import { AppError } from "../utils/AppError.js";
import { logServerError } from "../utils/server-error-logger.js";

export const errorHandler = (
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logServerError(err, req, res, err.statusCode);
    }

    return res.status(err.statusCode).json({
      message: err.message,
    });
  }

  if (typeof err === "object" && err !== null && "type" in err) {
    if (err.type === "entity.parse.failed") {
      return res.status(400).json({
        message: "فرمت JSON درخواست نامعتبر است.",
      });
    }

    if (err.type === "entity.too.large") {
      return res.status(413).json({
        message: "حجم درخواست بیش از حد مجاز است.",
      });
    }
  }

  logServerError(err, req, res, 500);

  return res.status(500).json({
    message: "خطای داخلی سرور.",
  });
};
