// src/lib/quick-add/payload.test.ts
import { describe, it, expect } from 'vitest';
import { buildExpenseEntry, buildIncomeEntry, shouldSeedProfileIncome, todayIso } from './payload';

describe('quick-add payload builders', () => {
  it('falls back to a named merchant when the note is empty', () => {
    const e = buildExpenseEntry({ amount: 0, note: '', category: 'other', source: 'manual' });
    expect(e.merchant).toBe('Quick Expense');
    expect(e.amount).toBe(0);
    expect(e.note).toBeUndefined();
  });

  it('keeps line items only for receipt-sourced expenses', () => {
    const withLines = buildExpenseEntry({ amount: 12, note: 'Shop', category: 'groceries', source: 'receipt', lineItems: [] });
    expect(withLines.lineItems).toEqual([]);
    const manual = buildExpenseEntry({ amount: 12, note: 'Shop', category: 'groceries', source: 'manual', lineItems: [] });
    expect(manual.lineItems).toBeUndefined();
  });

  it('builds income with one_time frequency and manual entry source', () => {
    const inc = buildIncomeEntry({ amount: 500, note: 'Gift', category: 'other', source: 'manual' });
    expect(inc.frequency).toBe('one_time');
    expect(inc.source).toBe('Gift');
    expect(inc.entrySource).toBe('manual');
  });

  it('uses the provided date over today', () => {
    const e = buildExpenseEntry({ amount: 1, note: 'x', category: 'other', source: 'manual', date: '2026-01-02' });
    expect(e.date).toBe('2026-01-02');
    expect(todayIso(new Date('2026-03-04T10:00:00Z'))).toBe('2026-03-04');
  });

  it('seeds the profile income only when it is unset or zero', () => {
    expect(shouldSeedProfileIncome(null)).toBe(false);
    expect(shouldSeedProfileIncome({ answers: { income: 0 } })).toBe(true);
    expect(shouldSeedProfileIncome({ answers: {} })).toBe(true);
    expect(shouldSeedProfileIncome({ answers: { income: 15000 } })).toBe(false);
  });
});
