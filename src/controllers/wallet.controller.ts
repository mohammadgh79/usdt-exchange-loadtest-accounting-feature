import type { Response } from "express";
import type { AuthRequest } from "../middlewares/auth.middlewares.js";
import { Wallet } from "../models/wallet.model.js";
import { Transaction } from "../models/transaction.model.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { AppError } from "../utils/AppError.js";
import { Types } from "mongoose";
import { transactionPaginationSchema } from "../validators/transaction-query.validator.js";


export const getWallet = asyncHandler(
  async (req: AuthRequest, res: Response) => {
    if (!req.user) {
      throw new AppError("دسترسی غیرمجاز", 401);
    }

    const userId = new Types.ObjectId(req.user.id);

    const wallet = await Wallet.findOne({ userId });

    if (!wallet) {
      throw new AppError("کیف پول حساب کاربری یافت نشد", 500);
    }

    return res.json({
      _id: wallet._id,
      userId: wallet.userId,
      amountToman: wallet.amountToman.toString(),
      amountUSDT: wallet.amountUSDT.toString(),
      createdAt: wallet.createdAt,
      updatedAt: wallet.updatedAt,
    });
  },
);



export const getTransactions = asyncHandler(
  async (req: AuthRequest, res: Response) => {
    if (!req.user) {
      throw new AppError("دسترسی غیرمجاز", 401);
    }

    const userId = new Types.ObjectId(req.user.id);

   const parsedQuery = transactionPaginationSchema.safeParse(req.query);

if (!parsedQuery.success) {
  throw new AppError("پارامترهای صفحه‌بندی نامعتبر هستند", 400);
}

const { page, limit } = parsedQuery.data;
const skip = (page - 1) * limit;

    const transactions = await Transaction.find({
      userId: userId,
    })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    const total = await Transaction.countDocuments({
      userId: userId,
    });

    const totalPages = Math.ceil(total / limit);

    res.json({
      transactions,

      pagination: {
        page,
        limit,
        total,
        totalPages,
      },
    });
  },
);



export const getDailySummary = asyncHandler(
  async (req: AuthRequest, res: Response) => {
    if (!req.user) {
      throw new AppError("دسترسی غیرمجاز", 401);
    }

    const userId = new Types.ObjectId(req.user.id);

    const parsedQuery = transactionPaginationSchema.safeParse(req.query);

    if (!parsedQuery.success) {
      throw new AppError("پارامترهای صفحه‌بندی نامعتبر هستند", 400);
    }

    const { page, limit } = parsedQuery.data;
    const skip = (page - 1) * limit;

    const result = await Transaction.aggregate([
      {
        $match: {
          userId,
          status: "COMPLETED",
          type: { $in: ["BUY", "SELL"] },
        },
      },
      {
        $group: {
          _id: {
            $dateToString: {
              format: "%Y-%m-%d",
              date: "$createdAt",
              timezone: "UTC",
            },
          },
          buy: {
            $sum: {
              $cond: [
                { $eq: ["$type", "BUY"] },
                { $toDouble: "$amountUSDT" },
                0,
              ],
            },
          },
          sell: {
            $sum: {
              $cond: [
                { $eq: ["$type", "SELL"] },
                { $toDouble: "$amountUSDT" },
                0,
              ],
            },
          },
        },
      },
      {
        $sort: { _id: -1 },
      },
      {
        $facet: {
          metadata: [
            { $count: "totalDays" },
          ],
          days: [
            { $skip: skip },
            { $limit: limit },
            {
              $project: {
                _id: 0,
                date: {
                  $dateFromString: {
                    dateString: "$_id",
                    timezone: "UTC",
                  },
                },
                buy: 1,
                sell: 1,
              },
            },
            { $sort: { date: 1 } },
          ],
        },
      },
    ]);

    const days = result[0]?.days ?? [];
    const totalDays = result[0]?.metadata[0]?.totalDays ?? 0;
    const totalPages = Math.ceil(totalDays / limit);

    return res.json({
      days,
      pagination: {
        page,
        limit,
        totalDays,
        totalPages,
      },
      totalPages,
    });
  },
);
