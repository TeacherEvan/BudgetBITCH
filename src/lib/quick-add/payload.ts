// src/lib/quick-add/payload.ts
// Pure builders for the Quick Add save path — no React, no DB, table-testable.
import type { ExpenseCategory, IncomeCategory, ReceiptLineItem } from '@/lib/types/budget';
import type { CurrencyCode } from '@/lib/utils/currency';
import { toISODate } from '@/lib/utils/date';

export interface ManualExpenseInput {
  amount: number;
  note: string;
  category: ExpenseCategory;
  source: 'manual' | 'voice' | 'import' | 'receipt';
  lineItems?: ReceiptLineItem[];
  /** ISO date (YYYY-MM-DD); defaults to today. */
  date?: string;
}

export interface ManualIncomeInput {
  amount: number;
  note: string;
  category: IncomeCategory;
  source: 'manual' | 'import';
  date?: string;
}

/** Today's date as YYYY-MM-DD in local time (not the UTC slice). */
export function todayIso(now: Date = new Date()): string {
  return toISODate(now);
}

/** Build the expense payload Quick Add hands to the store. */
export function buildExpenseEntry(input: ManualExpenseInput) {
  return {
    amount: input.amount,
    merchant: input.note || 'Quick Expense',
    category: input.category,
    date: input.date ?? todayIso(),
    source: input.source,
    note: input.note || undefined,
    lineItems: input.source === 'receipt' ? input.lineItems : undefined,
  };
}

/** Build the income payload Quick Add hands to the store. */
export function buildIncomeEntry(input: ManualIncomeInput) {
  return {
    amount: input.amount,
    source: input.note || 'Quick Income',
    category: input.category,
    frequency: 'one_time' as const,
    date: input.date ?? todayIso(),
    note: input.note || undefined,
    entrySource: input.source,
  };
}

/** Seed the profile's monthly income baseline only when it is unset or zero. */
export function shouldSeedProfileIncome<T extends { answers?: { income?: number } }>(
  profile: T | null | undefined,
): profile is T {
  return Boolean(profile && (!profile.answers?.income || profile.answers.income === 0));
}

export interface ScannedReceiptInput {
  amount: number;
  merchant: string;
  category: ExpenseCategory;
  date?: string;
  lineItems?: ReceiptLineItem[];
  /** Raw tax field from the scan form (string or number). */
  tax?: string | number;
  /** Currency the saved `amount` is denominated in (the user's board currency). */
  currency?: CurrencyCode;
  /** Receipt total exactly as printed, before FX conversion. */
  originalAmount?: number;
  /** Currency of `originalAmount`. */
  originalCurrency?: CurrencyCode;
}

/** Round to cents and parse the optional tax field. */
export function normaliseScanAmount(amount: number): number {
  return Math.round(amount * 100) / 100;
}

export function parseTaxValue(tax: string | number | undefined): number | undefined {
  if (tax === undefined || tax === '') return undefined;
  const n = typeof tax === 'number' ? tax : parseFloat(tax);
  return Number.isFinite(n) ? n : undefined;
}

/** Build the expense entry a confirmed scanned receipt hands to the store. */
export function buildScannedReceiptEntry(input: ScannedReceiptInput) {
  return {
    amount: normaliseScanAmount(input.amount),
    merchant: input.merchant.trim() || 'Photo Receipt',
    category: input.category,
    date: input.date ?? todayIso(),
    source: 'receipt' as const,
    note: 'Scanned receipt photo',
    lineItems: input.lineItems,
    tax: parseTaxValue(input.tax),
    ...(input.currency ? { currency: input.currency } : {}),
    ...(input.originalAmount !== undefined
      ? {
          originalAmount: input.originalAmount,
          ...(input.originalCurrency ? { originalCurrency: input.originalCurrency } : {}),
        }
      : {}),
  };
}

export interface VerifiedSmsInput {
  amount: number;
  merchant: string;
  category: ExpenseCategory | IncomeCategory;
  date: string;
}

/** Build the expense entry a confirmed Inbox SMS/email hands to the store. */
export function buildVerifiedSmsExpense(input: VerifiedSmsInput) {
  return {
    amount: input.amount,
    merchant: input.merchant,
    category: input.category as ExpenseCategory,
    date: input.date,
    source: 'import' as const,
    note: 'Inbox SMS/Email',
  };
}

/** Build the income entry a confirmed Inbox SMS/email hands to the store. */
export function buildVerifiedSmsIncome(input: VerifiedSmsInput, category: IncomeCategory) {
  return {
    amount: input.amount,
    source: input.merchant,
    category,
    frequency: 'one_time' as const,
    date: input.date,
    note: 'Inbox SMS/Email',
    entrySource: 'import' as const,
  };
}
