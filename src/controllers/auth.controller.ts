
import type { Request, Response } from "express";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { Wallet } from "../models/wallet.model.js";
import { User } from "../models/user.model.js";
import type { AuthRequest } from "../middlewares/auth.middlewares.js";
import { AppError } from "../utils/AppError.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const generateToken = (
  userId: string,
  role: "user" | "admin",
  permissions: string[],
) => {
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    throw new AppError("ØªÙ†Ø¸ÛŒÙ…Ø§Øª Ø§ØØ±Ø§Ø² Ù‡ÙˆÛŒØª Ø³Ø±ÙˆØ± Ú©Ø§Ù…Ù„ Ù†ÛŒØ³Øª", 500);
  }

  return jwt.sign({ id: userId, role, permissions }, secret, {
    expiresIn: "7d",
  });
};

export const register = asyncHandler(async (req: Request, res: Response) => {
  const { name, email, password } = req.body;
  const session = await mongoose.startSession();

  let user: InstanceType<typeof User> | null = null;

  try {
    user = await session.withTransaction(async () => {
      const existingUser = await User.findOne({ email }).session(session);

      if (existingUser) {
        throw new AppError("Ø§ÛŒÙ† Ø§ÛŒÙ…ÛŒÙ„ Ù‚Ø¨Ù„Ø§Ù‹ Ø«Ø¨Øªâ€ŒÙ†Ø§Ù… Ø´Ø¯Ù‡", 409);
      }

      const [createdUser] = await User.create(
        [{ name, email, password, role: "user", permissions: [] }],
        { session },
      );

      if (!createdUser) {
        throw new AppError("Ø®Ø·Ø§ Ø¯Ø± Ø§ÛŒØ¬Ø§Ø¯ ØØ³Ø§Ø¨ Ú©Ø§Ø±Ø¨Ø±ÛŒ", 500);
      }

      await Wallet.create(
        [
          {
            userId: createdUser._id,
            amountToman: 0,
            amountUSDT: 0,
          },
        ],
        { session },
      );

      return createdUser;
    }) ?? null;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === 11000 &&
      "keyPattern" in error &&
      typeof error.keyPattern === "object" &&
      error.keyPattern !== null &&
      "email" in error.keyPattern
    ) {
      throw new AppError("Ø§ÛŒÙ† Ø§ÛŒÙ…ÛŒÙ„ Ù‚Ø¨Ù„Ø§Ù‹ Ø«Ø¨Øªâ€ŒÙ†Ø§Ù… Ø´Ø¯Ù‡", 409);
    }

    throw error;
  } finally {
    await session.endSession();
  }

  if (!user) {
    throw new AppError("Ø«Ø¨Øªâ€ŒÙ†Ø§Ù… Ø§Ù†Ø¬Ø§Ù… Ù†Ø´Ø¯", 500);
  }

  const token = generateToken(user.id, user.role, user.permissions ?? []);

  return res.status(201).json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    },
    token,
  });
});

export const login = asyncHandler(async (req: Request, res: Response) => {
  const { email, password } = req.body;

  const user = await User.findOne({ email });

  if (!user || !(await user.comparePassword(password))) {
    throw new AppError("Ø§ÛŒÙ…ÛŒÙ„ ÛŒØ§ Ø±Ù…Ø² Ø¹Ø¨ÙˆØ± Ø§Ø´ØªØ¨Ø§Ù‡ Ø§Ø³Øª", 401);
  }

  const token = generateToken(user.id, user.role, user.permissions ?? []);

  return res.json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    },
    token,
  });
});

export const getMe = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = await User.findById(req.user?.id).select("-password");

  if (!user) {
    throw new AppError("Ú©Ø§Ø±Ø¨Ø± Ù¾ÛŒØ¯Ø§ Ù†Ø´Ø¯", 404);
  }

  return res.json(user);
});
