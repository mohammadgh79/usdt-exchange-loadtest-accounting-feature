
import type { RequestHandler } from "express";
import { redisClient } from "../config/redis.js";
import { AppError } from "../utils/AppError.js";

const rateLimitScript = `
  local current = redis.call("INCR", KEYS[1])

  if current == 1 then
    redis.call("EXPIRE", KEYS[1], ARGV[1])
  end

  local ttl = redis.call("TTL", KEYS[1])

  return { current, ttl }
`;

const createAuthRateLimiter = (
  keyPrefix: string,
  limit: number,
  windowSeconds: number,
): RequestHandler => {
  return async (req, res, next) => {
    try {
      const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
      const key = `${keyPrefix}:${ip}`;

      const result = await redisClient.eval(
        rateLimitScript,
        1,
        key,
        windowSeconds,
      ) as [number, number];

      const [count, ttl] = result;

      res.setHeader("RateLimit-Limit", String(limit));
      res.setHeader("RateLimit-Remaining", String(Math.max(0, limit - count)));

      if (count > limit) {
        res.setHeader("Retry-After", String(Math.max(1, ttl)));

        return res.status(429).json({
          message: "تعداد درخواست‌ها بیش از حد مجاز است. کمی بعد دوباره تلاش کنید.",
        });
      }

      next();
    } catch (error) {
      next(
        new AppError(
          "سرویس احراز هویت موقتاً در دسترس نیست.",
          503,
        ),
      );
    }
  };
};

export const loginRateLimiter = createAuthRateLimiter(
  "rate-limit:auth:login",
  10,
  15 * 60,
);

export const registerRateLimiter = createAuthRateLimiter(
  "rate-limit:auth:register",
  5,
  15 * 60,
);
