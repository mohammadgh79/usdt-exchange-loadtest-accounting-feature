
import { Schema, model } from "mongoose";
import type { IJournalEntry } from "./journal-entry.interface.js";

const journalEntrySchema = new Schema<IJournalEntry>(
  {
    transactionId: {
      type: Schema.Types.ObjectId,
      ref: "Transaction",
      immutable: true,
    },

    sourceType: {
      type: String,
      enum: ["BUY", "SELL", "DEPOSIT", "WITHDRAW", "OPENING_BALANCE"],
      required: true,
      immutable: true,
    },

    description: {
      type: String,
      required: true,
      trim: true,
    },

    totalDebitToman: {
      type: Schema.Types.Decimal128,
      required: true,
    },

    totalCreditToman: {
      type: Schema.Types.Decimal128,
      required: true,
    },
  },
  {
    timestamps: true,
  },
);

journalEntrySchema.index(
  { transactionId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      transactionId: { $type: "objectId" },
    },
  },
);
journalEntrySchema.index(
  { sourceType: 1 },
  {
    unique: true,
    partialFilterExpression: {
      sourceType: "OPENING_BALANCE",
    },
  },
);
export const JournalEntry = model<IJournalEntry>(
  "JournalEntry",
  journalEntrySchema,
);
