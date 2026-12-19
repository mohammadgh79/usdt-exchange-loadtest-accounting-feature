
import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { User } from "../models/user.model.js";
import { logServerError } from "../utils/server-error-logger.js";

export interface AuthRequest extends Request {
  user?: {
    id: string;
    role: "user" | "admin";
    permissions: string[];
  };
}

export const protect = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        message: "دسترسی غیرمجاز، توکن ارسال نشده است.",
      });
    }

    const token = authHeader.split(" ")[1];

    if (!token) {
      return res.status(401).json({
        message: "توکن نامعتبر است.",
      });
    }

    const secret = process.env.JWT_SECRET;

    if (!secret) {
      throw new Error("JWT_SECRET is not configured");
    }

    const decoded = jwt.verify(token, secret) as { id: string };

    if (!decoded || typeof decoded.id !== "string") {
      return res.status(401).json({
        message: "توکن نامعتبر است.",
      });
    }

    const user = await User.findById(decoded.id);

    if (!user) {
      return res.status(401).json({
        message: "کاربر یافت نشد.",
      });
    }

    req.user = {
      id: user.id,
      role: user.role,
      permissions: user.permissions ?? [],
    };

    next();
  } catch (error) {
    if (
      error instanceof jwt.JsonWebTokenError ||
      error instanceof jwt.TokenExpiredError ||
      error instanceof jwt.NotBeforeError
    ) {
      return res.status(401).json({
        message: "توکن نامعتبر یا منقضی‌شده است.",
      });
    }

    const isDatabaseError =
      error instanceof Error &&
      (
        error.name.startsWith("Mongo") ||
        error.name === "MongooseError" ||
        error.name === "MongoServerSelectionError"
      );

    const statusCode = isDatabaseError ? 503 : 500;

    logServerError(error, req, res, statusCode);

    return res.status(statusCode).json({
      message: isDatabaseError
        ? "سرویس در حال حاضر موقتاً در دسترس نیست."
        : "خطای داخلی سرور.",
    });
  }
};

export const requirePermission = (permission: string) => {
  return (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ) => {
    if (!req.user) {
      return res.status(401).json({
        message: "ابتدا باید وارد حساب کاربری شوید.",
      });
    }

    if (!req.user.permissions.includes(permission)) {
      return res.status(403).json({
        message: "شما دسترسی لازم برای انجام این عملیات را ندارید.",
      });
    }

    next();
  };
};
