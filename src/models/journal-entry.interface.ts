
import type { Types } from "mongoose";

export type JournalSourceType =
  | "BUY"
  | "SELL"
  | "DEPOSIT"
  | "WITHDRAW"
  | "OPENING_BALANCE";

export interface IJournalEntry {
  transactionId?: Types.ObjectId;
  sourceType: JournalSourceType;
  description: string;
  totalDebitToman: Types.Decimal128;
  totalCreditToman: Types.Decimal128;
  createdAt: Date;
  updatedAt: Date;
}
