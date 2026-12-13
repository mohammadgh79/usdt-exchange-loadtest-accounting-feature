
import { Router } from "express";

import {
  protect,
  requirePermission,
} from "../middlewares/auth.middlewares.js";
import { adminOnly } from "../middlewares/role.middleware.js";
import { validate } from "../middlewares/validate.middleware.js";

import { transactionLimitSchema } from "../validators/transaction-limit.validator.js";

import {
  getAdminTransactionLimits,
  updateAdminTransactionLimits,
  getAdminTransactionAnalyticsReport,
  getAdminAnalytics,
  getAdminAccountingReport,
} from "../controllers/admin.controller.js";


const router = Router();

router.get(
  "/transaction-limits",
  protect,
  adminOnly,
  requirePermission("transaction-limits:read"),
  getAdminTransactionLimits,
);

router.patch(
  "/transaction-limits",
  protect,
  adminOnly,
  requirePermission("transaction-limits:update"),
  validate(transactionLimitSchema),
  updateAdminTransactionLimits,
);

router.get(
  "/analytics/overview",
  protect,
  adminOnly,
  requirePermission("analytics:read"),
  getAdminAnalytics,
);
router.get(
  "/analytics/transactions",
  protect,
  adminOnly,
  requirePermission("analytics:read"),
  getAdminTransactionAnalyticsReport,
);
router.get(
  "/accounting/report",
  protect,
  adminOnly,
  requirePermission("analytics:read"),
  getAdminAccountingReport,
);
export default router;
