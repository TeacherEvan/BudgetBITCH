// src/lib/quick-add/payload.ts
// Pure builders for the Quick Add save path — no React, no DB, table-testable.
import type { ExpenseCategory, IncomeCategory, ReceiptLineItem } from '@/lib/types/budget';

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

/** Today's date as YYYY-MM-DD in local time. */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().split('T')[0];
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
