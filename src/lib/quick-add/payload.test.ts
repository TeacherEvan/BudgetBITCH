// src/lib/quick-add/payload.test.ts
import { describe, it, expect } from 'vitest';
import { buildExpenseEntry, buildIncomeEntry, shouldSeedProfileIncome, todayIso, buildScannedReceiptEntry, buildVerifiedSmsExpense, buildVerifiedSmsIncome, normaliseScanAmount, parseTaxValue } from './payload';

describe('quick-add payload builders', () => {
  it('falls back to a named merchant when the note is empty', () => {
    const e = buildExpenseEntry({ amount: 0, note: '', category: 'other', source: 'manual' });
    expect(e.merchant).toBe('Quick Expense');
    expect(e.amount).toBe(0);
    expect(e.note).toBeUndefined();
  });

  it('keeps line items only for receipt-sourced expenses', () => {
    const withLines = buildExpenseEntry({ amount: 12, note: 'Shop', category: 'food', source: 'receipt', lineItems: [] });
    expect(withLines.lineItems).toEqual([]);
    const manual = buildExpenseEntry({ amount: 12, note: 'Shop', category: 'food', source: 'manual', lineItems: [] });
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

describe('scanned receipt + verified SMS builders', () => {
  it('rounds to cents and blanks an unparsable tax value', () => {
    expect(normaliseScanAmount(12.3456)).toBe(12.35);
    expect(parseTaxValue('abc')).toBeUndefined();
    expect(parseTaxValue('')).toBeUndefined();
    expect(parseTaxValue('3.5')).toBe(3.5);
  });

  it('names an unnamed receipt and keeps its line items', () => {
    const e = buildScannedReceiptEntry({ amount: 45.5, merchant: '   ', category: 'food', lineItems: [] });
    expect(e.merchant).toBe('Photo Receipt');
    expect(e.source).toBe('receipt');
    expect(e.lineItems).toEqual([]);
    expect(e.tax).toBeUndefined();
  });

  it('carries FX metadata onto the scanned receipt entry', () => {
    const e = buildScannedReceiptEntry({
      amount: 100,
      merchant: 'Shop',
      category: 'food',
      currency: 'ZAR',
      originalAmount: 5.4,
      originalCurrency: 'USD',
    });
    expect(e.currency).toBe('ZAR');
    expect(e.originalAmount).toBe(5.4);
    expect(e.originalCurrency).toBe('USD');
  });

  it('formats todayIso from the local calendar date', () => {
    expect(todayIso(new Date(2026, 10, 24, 1, 0, 0))).toBe('2026-11-24');
  });

  it('builds an imported expense for a verified SMS', () => {
    const e = buildVerifiedSmsExpense({ amount: 99, merchant: 'Shoprite', category: 'food', date: '2026-02-01' });
    expect(e.source).toBe('import');
    expect(e.note).toBe('Inbox SMS/Email');
  });

  it('builds a one-time imported income for a verified SMS', () => {
    const i = buildVerifiedSmsIncome({ amount: 5000, merchant: 'Employer', category: 'other', date: '2026-02-01' }, 'salary');
    expect(i.frequency).toBe('one_time');
    expect(i.entrySource).toBe('import');
    expect(i.source).toBe('Employer');
  });
});
