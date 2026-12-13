
import type { Response } from "express";
import type { AuthRequest } from "../middlewares/auth.middlewares.js";

import { getAdminTransactionAnalytics, getAdminAnalyticsOverview, } from "../services/analytics.service.js";
import { getAccountingReport } from "../services/accounting-report.service.js";

import {
  getTransactionLimits,
  updateTransactionLimits,
} from "../services/transaction-limit.service.js";

import { asyncHandler } from "../utils/asyncHandler.js";
import { AppError } from "../utils/AppError.js";

export const getAdminTransactionLimits = asyncHandler(
  async (_req: AuthRequest, res: Response) => {
    const limits = await getTransactionLimits();

    res.json({
      limits,
    });
  },
);

export const updateAdminTransactionLimits = asyncHandler(
  async (req: AuthRequest, res: Response) => {
    if (!req.user) {
      throw new AppError("دسترسی غیرمجاز", 401);
    }

    const limits = await updateTransactionLimits(req.body);

    if (!limits) {
      throw new AppError(
        "به‌روزرسانی محدودیت‌ها انجام نشد",
        500,
      );
    }

    res.json({
      message: "محدودیت‌های تراکنش با موفقیت به‌روزرسانی شدند",
      limits,
    });
  },
);

export const getAdminAnalytics = asyncHandler(
  async (_req: AuthRequest, res: Response) => {
    const overview = await getAdminAnalyticsOverview();

    res.json({
      overview,
    });
  },
);

export const getAdminTransactionAnalyticsReport = asyncHandler(
  async (req: AuthRequest, res: Response) => {
    const { from, to } = req.query;

    if (typeof from !== "string" || typeof to !== "string") {
      throw new AppError("تاریخ شروع و پایان الزامی هستند.", 400);
    }

    const datePattern = /^\d{4}-\d{2}-\d{2}$/;

    if (!datePattern.test(from) || !datePattern.test(to)) {
      throw new AppError("فرمت تاریخ باید YYYY-MM-DD باشد.", 400);
    }

    const fromDate = new Date(`${from}T00:00:00.000Z`);
    const toDate = new Date(`${to}T00:00:00.000Z`);

    if (
      Number.isNaN(fromDate.getTime()) ||
      Number.isNaN(toDate.getTime()) ||
      fromDate.toISOString().slice(0, 10) !== from ||
      toDate.toISOString().slice(0, 10) !== to
    ) {
      throw new AppError("تاریخ واردشده معتبر نیست.", 400);
    }

    if (fromDate > toDate) {
      throw new AppError("تاریخ شروع نباید بعد از تاریخ پایان باشد.", 400);
    }

    const reportRangeDays =
      (toDate.getTime() - fromDate.getTime()) /
        (24 * 60 * 60 * 1000) +
      1;

    if (reportRangeDays > 90) {
      throw new AppError("بازه گزارش نمی‌تواند بیشتر از ۹۰ روز باشد.", 400);
    }

    toDate.setUTCDate(toDate.getUTCDate() + 1);

    const analytics = await getAdminTransactionAnalytics(
      fromDate,
      toDate,
    );

    res.json({
      analytics,
    });
  },
);

export const getAdminAccountingReport = asyncHandler(
  async (_req: AuthRequest, res: Response) => {
    const report = await getAccountingReport();

    res.json({
      report,
    });
  },
);
