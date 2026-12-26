import type { ExpenseEntry, ExpenseCategory, CriticalExpenseCommitment } from '@/lib/types/budget';
import { getDB, putWithStamp, putManyWithStamp, generateId } from '../local-db';
import { logUserAction } from '@/lib/utils/action-logger';
import { getCurrentMember } from '../current-member';
import { toISODate } from '@/lib/utils/date';

// Expenses
export async function addExpense(expense: ExpenseEntry): Promise<void> {
  const member = getCurrentMember();
  // Stamp attribution so the synced-account dashboard can break down by member.
  if (!expense.createdByName) expense.createdByName = member ?? 'Personal';
  // Stamp the date of entry (distinct from `date`, the purchase date on the
  // receipt). `??=`-style: a caller-provided value (sync/replay) is preserved.
  // F29: entryDate is a LOCAL calendar date (same clock as `date` everywhere else).
  if (!expense.entryDate) expense.entryDate = toISODate(new Date());
  await putWithStamp('expenses', expense);
  logUserAction(`Add expense ${expense.category} ${expense.amount} (${expense.merchant || 'n/a'})`);
}

/**
 * Bulk add expenses in a single transaction, stamping localWrites in batch
 * and emitting BOARD_CHANGED_EVENT once for the whole set.
 */
export async function addExpensesBulk(expenses: ExpenseEntry[]): Promise<void> {
  if (expenses.length === 0) return;
  const member = getCurrentMember() ?? 'Personal';
  const today = toISODate(new Date());

  const prepared = expenses.map((e) => ({
    ...e,
    createdByName: e.createdByName || member,
    entryDate: e.entryDate || today,
  }));

  // Single atomic transaction: data + stamps together.
  // (putManyWithStamp already emits BOARD_CHANGED_EVENT once.)
  await putManyWithStamp('expenses', prepared, (v) => String(v.id));

  logUserAction(`Add bulk expenses (${prepared.length} items)`);
}

export async function updateExpense(expense: ExpenseEntry): Promise<void> {
  if (!expense.createdByName) expense.createdByName = getCurrentMember() ?? 'Personal';
  await putWithStamp('expenses', expense);
  logUserAction(`Update expense ${expense.category} ${expense.amount} (${expense.merchant || 'n/a'})`);
}

export async function deleteExpense(id: string): Promise<void> {
  await putWithStamp('expenses', null, id);
  logUserAction(`Delete expense ${id}`);
}

export async function getExpense(id: string): Promise<ExpenseEntry | undefined> {
  const db = await getDB();
  return db.get('expenses', id);
}

export async function getExpenses(): Promise<ExpenseEntry[]> {
  const db = await getDB();
  return db.getAll('expenses');
}

export async function getExpensesByDateRange(startDate: string, endDate: string): Promise<ExpenseEntry[]> {
  const db = await getDB();
  const all = await db.getAllFromIndex('expenses', 'by-date', IDBKeyRange.bound(startDate, endDate));
  return all;
}

export async function getExpensesByCategory(category: ExpenseCategory): Promise<ExpenseEntry[]> {
  const db = await getDB();
  return db.getAllFromIndex('expenses', 'by-category', category);
}

/**
 * Repeat Purchase: clone an existing expense as a fresh entry with today's
 * date. The clone carries the same merchant/amount/category/lineItems so the
 * user can log the same purchase again without re-typing. `repeatedFrom`
 * links back to the original for lineage/audit.
 */
export async function repeatExpense(id: string): Promise<ExpenseEntry | null> {
  const db = await getDB();
  const original = await db.get('expenses', id);
  if (!original) return null;

  const clone: ExpenseEntry = {
    ...original,
    id: generateId(),
    date: toISODate(new Date()),
    // A repeat is a NEW entry made today — never inherit the original's
    // entry date, or the purchase-vs-entry split lies about the clone.
    entryDate: toISODate(new Date()),
    note: original.note,
    source: 'manual',
    repeatedFrom: original.id,
  };

  await addExpense(clone);
  return clone;
}

// Critical Expense Commitments
export async function saveCriticalExpenseCommitment(commitment: CriticalExpenseCommitment): Promise<void> {
  await putWithStamp('criticalExpenseCommitments', commitment, commitment.month);
}

export async function getCriticalExpenseCommitment(month: string): Promise<CriticalExpenseCommitment | undefined> {
  const db = await getDB();
  return db.get('criticalExpenseCommitments', month);
}

export async function deleteCriticalExpenseCommitment(month: string): Promise<void> {
  await putWithStamp('criticalExpenseCommitments', null, month);
}
