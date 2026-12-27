// hooks/use-local-db.ts
'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import type { 
  WizardProfile, 
  ExpenseEntry, 
  IncomeEntry,
  BudgetCategory, 
  Bill, 
  SavingsGoal, 
  CriticalExpenseCommitment,
  ExpenseCategory,
  NetWorthSnapshot,
  Debt 
} from '@/lib/types/budget';

type Asset = NetWorthSnapshot['assets'][number];
type Liability = NetWorthSnapshot['liabilities'][number];

export type { Asset, Liability };
import { 
  saveWizardProfile, 
  getWizardProfile, 
  clearWizardProfile,
  addExpense,
  updateExpense,
  deleteExpense,
  getExpenses,
  getExpensesByCategory,
  addIncome,
  updateIncome,
  deleteIncome,
  getIncomes,
  saveBudgetCategory,
  getBudgetCategory,
  getAllBudgets,
  addBill,
  updateBill,
  deleteBill,
  getAllBills,
  addSavingsGoal,
  updateSavingsGoal,
  deleteSavingsGoal,
  getAllSavingsGoals,
  saveNetWorthSnapshot,
  getLatestNetWorthSnapshot,
  addDebt,
  updateDebt,
  deleteDebt,
  getAllDebts,
  saveCriticalExpenseCommitment,
  getCriticalExpenseCommitment,
  generateId,
} from '@/lib/db/local-db';
import { useCollectionStore, runSharedDelete } from './use-collection-store';
import { useDatabaseListener, useRequestSeq } from './db-listener';

/** Shared comparator for date-ordered collections. */
const byDateDesc = (a: { date: string }, b: { date: string }) => (b.date > a.date ? 1 : b.date < a.date ? -1 : 0);

export { useDatabaseListener, useRequestSeq } from './db-listener';

export type LoadState = { loading: boolean; error: Error | null };

const WIZARD_PROFILE_STORES = ['wizardProfile'] as const;
const EXPENSES_STORES = ['expenses'] as const;
const INCOMES_STORES = ['incomes'] as const;
const BUDGETS_STORES = ['budgets'] as const;
const BILLS_STORES = ['bills'] as const;
const SAVINGS_GOALS_STORES = ['savingsGoals'] as const;
const COMMITMENTS_STORES = ['criticalExpenseCommitments'] as const;
const NET_WORTH_STORES = ['netWorthSnapshots'] as const;
const DEBTS_STORES = ['debts'] as const;
const FORECAST_STORES = ['budgets', 'wizardProfile'] as const;

// Wizard Profile
export function useWizardProfile() {
  const [profile, setProfile] = useState<WizardProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const reqSeq = useRequestSeq();

  const load = useCallback(() => {
    const mySeq = ++reqSeq.current;
    getWizardProfile().then(p => {
      if (reqSeq.current !== mySeq) return; // stale response — drop
      setProfile(p || null);
      setError(null);
      setLoading(false);
    }).catch((e: unknown) => {
      if (reqSeq.current !== mySeq) return;
      setError(e instanceof Error ? e : new Error(String(e)));
      setLoading(false);
    });
  }, [reqSeq]);

  useEffect(() => {
    load();
  }, [load]);

  useDatabaseListener(load, WIZARD_PROFILE_STORES);

  const save = useCallback(async (newProfile: WizardProfile) => {
    await saveWizardProfile(newProfile);
    setProfile(newProfile);
  }, []);

  const clear = useCallback(async () => {
    await clearWizardProfile();
    setProfile(null);
  }, []);

  return { profile, loading, error, save, clear };
}

// Expenses
export function useExpenses() {
  const { items: expenses, setItems: setExpenses, loading, error } = useCollectionStore(getExpenses, EXPENSES_STORES, byDateDesc);

  const add = useCallback(async (expense: Omit<ExpenseEntry, 'id'>) => {
    const newExpense = { ...expense, id: generateId() };
    await addExpense(newExpense);
    setExpenses(prev => [...prev, newExpense].sort(byDateDesc));
  }, [setExpenses]);

  const update = useCallback(async (expense: ExpenseEntry) => {
    await updateExpense(expense);
    setExpenses(prev => prev.map(e => e.id === expense.id ? expense : e).sort(byDateDesc));
  }, [setExpenses]);

  const remove = useCallback(async (id: string) => {
    if (await runSharedDelete('expenses', id, () => deleteExpense(id))) return;
    setExpenses(prev => prev.filter(e => e.id !== id));
  }, [setExpenses]);

  const getByCategory = useCallback(async (category: ExpenseCategory) => getExpensesByCategory(category), []);

  return { expenses, loading, error, add, update, remove, getByCategory };
}

// Incomes
export function useIncomes() {
  const { items: incomes, setItems: setIncomes, loading, error } = useCollectionStore(getIncomes, INCOMES_STORES, byDateDesc);

  const add = useCallback(async (income: Omit<IncomeEntry, 'id' | 'createdAt'>) => {
    const newIncome = { ...income, id: generateId(), createdAt: new Date().toISOString() };
    await addIncome(newIncome);
    setIncomes(prev => [...prev, newIncome].sort(byDateDesc));
  }, [setIncomes]);

  const update = useCallback(async (income: IncomeEntry) => {
    await updateIncome(income);
    setIncomes(prev => prev.map(i => i.id === income.id ? income : i).sort(byDateDesc));
  }, [setIncomes]);

  const remove = useCallback(async (id: string) => {
    if (await runSharedDelete('incomes', id, () => deleteIncome(id))) return;
    setIncomes(prev => prev.filter(i => i.id !== id));
  }, [setIncomes]);

  return { incomes, loading, error, add, update, remove };
}

// Budgets
export function useBudgets() {
  const { items: budgets, setItems: setBudgets, loading, error } = useCollectionStore(getAllBudgets, BUDGETS_STORES);

  const save = useCallback(async (budget: BudgetCategory) => {
    await saveBudgetCategory(budget);
    setBudgets(prev => {
      const exists = prev.find(b => b.category === budget.category);
      return exists ? prev.map(b => b.category === budget.category ? budget : b) : [...prev, budget];
    });
  }, [setBudgets]);

  const get = useCallback(async (category: ExpenseCategory) => getBudgetCategory(category), []);

  return { budgets, loading, error, save, get };
}

// Bills
export function useBills() {
  const { items: bills, setItems: setBills, loading, error } = useCollectionStore(getAllBills, BILLS_STORES);

  const add = useCallback(async (bill: Bill) => {
    await addBill(bill);
    setBills(prev => [...prev, bill]);
  }, [setBills]);

  const update = useCallback(async (bill: Bill) => {
    await updateBill(bill);
    setBills(prev => prev.map(b => b.id === bill.id ? bill : b));
  }, [setBills]);

  const remove = useCallback(async (id: string) => {
    if (await runSharedDelete('bills', id, () => deleteBill(id))) return;
    setBills(prev => prev.filter(b => b.id !== id));
  }, [setBills]);

  return { bills, loading, error, add, update, remove };
}

// Savings Goals
export function useSavingsGoals() {
  const { items: goals, setItems: setGoals, loading, error } = useCollectionStore(getAllSavingsGoals, SAVINGS_GOALS_STORES);

  const add = useCallback(async (goal: SavingsGoal) => {
    await addSavingsGoal(goal);
    setGoals(prev => [...prev, goal]);
  }, [setGoals]);

  const update = useCallback(async (goal: SavingsGoal) => {
    await updateSavingsGoal(goal);
    setGoals(prev => prev.map(g => g.id === goal.id ? goal : g));
  }, [setGoals]);

  const remove = useCallback(async (id: string) => {
    if (await runSharedDelete('savingsGoals', id, () => deleteSavingsGoal(id))) return;
    setGoals(prev => prev.filter(g => g.id !== id));
  }, [setGoals]);

  return { goals, loading, error, add, update, remove };
}

// Critical Expense Commitments
export function useCriticalExpenseCommitment(month?: string) {
  const [commitment, setCommitment] = useState<CriticalExpenseCommitment | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const reqSeq = useRequestSeq();

  const targetMonth = month || new Date().toISOString().slice(0, 7);

  const load = useCallback(() => {
    const mySeq = ++reqSeq.current;
    getCriticalExpenseCommitment(targetMonth).then(c => {
      if (reqSeq.current !== mySeq) return;
      setCommitment(c ?? null);
      setError(null);
      setLoading(false);
    }).catch((e: unknown) => {
      if (reqSeq.current !== mySeq) return;
      setError(e instanceof Error ? e : new Error(String(e)));
      setLoading(false);
    });
  }, [targetMonth, reqSeq]);

  useEffect(() => {
    load();
  }, [load]);

  useDatabaseListener(load, COMMITMENTS_STORES);

  const save = useCallback(async (newCommitment: CriticalExpenseCommitment) => {
    await saveCriticalExpenseCommitment(newCommitment);
    setCommitment(newCommitment);
  }, []);

  return { commitment, loading, error, save };
}

// Net Worth
export function useNetWorth() {
  const [snapshot, setSnapshot] = useState<NetWorthSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const reqSeq = useRequestSeq();

  const load = useCallback(() => {
    const mySeq = ++reqSeq.current;
    getLatestNetWorthSnapshot().then(s => {
      if (reqSeq.current !== mySeq) return;
      setSnapshot(s ?? null);
      setError(null);
      setLoading(false);
    }).catch((e: unknown) => {
      if (reqSeq.current !== mySeq) return;
      setError(e instanceof Error ? e : new Error(String(e)));
      setLoading(false);
    });
  }, [reqSeq]);

  useEffect(() => {
    load();
  }, [load]);

  useDatabaseListener(load, NET_WORTH_STORES);

  /**
   * N7b: net-worth snapshots are keyed by date, so two writes assembled from
   * the same render-time state overwrite each other. Serialize mutations and
   * re-read the latest snapshot from IndexedDB immediately before each write.
   */
  const mutationChain = useRef<Promise<unknown>>(Promise.resolve());
  const runMutation = useCallback((fn: () => Promise<void>): Promise<void> => {
    const next = mutationChain.current.then(fn, fn);
    mutationChain.current = next.catch(() => undefined);
    return next;
  }, []);

  const freshSnapshot = useCallback(async (): Promise<NetWorthSnapshot> => {
    return (await getLatestNetWorthSnapshot()) ?? {
      date: new Date().toISOString().slice(0, 10),
      assets: [],
      liabilities: [],
      netWorth: 0,
    };
  }, []);

  const addAsset = useCallback(async (asset: Asset) => {
    await runMutation(async () => {
      const base = await freshSnapshot();
      const newAssets = [...base.assets, { ...asset, id: generateId() }];
      const newSnapshot = { ...base, assets: newAssets };
      await saveNetWorthSnapshot(newSnapshot);
      setSnapshot(newSnapshot);
    });
  }, [freshSnapshot, runMutation]);

  const updateAsset = useCallback(async (asset: Asset) => {
    await runMutation(async () => {
      const base = await freshSnapshot();
      const newAssets = base.assets.map(a => a.id === asset.id ? asset : a);
      const newSnapshot = { ...base, assets: newAssets };
      await saveNetWorthSnapshot(newSnapshot);
      setSnapshot(newSnapshot);
    });
  }, [freshSnapshot, runMutation]);

  const removeAsset = useCallback(async (id: string) => {
    await runMutation(async () => {
      const base = await freshSnapshot();
      const newAssets = base.assets.filter(a => a.id !== id);
      const newSnapshot = { ...base, assets: newAssets };
      await saveNetWorthSnapshot(newSnapshot);
      setSnapshot(newSnapshot);
    });
  }, [freshSnapshot, runMutation]);

  const addLiability = useCallback(async (liability: Liability) => {
    await runMutation(async () => {
      const base = await freshSnapshot();
      const newLiabilities = [...base.liabilities, { ...liability, id: generateId() }];
      const newSnapshot = { ...base, liabilities: newLiabilities };
      await saveNetWorthSnapshot(newSnapshot);
      setSnapshot(newSnapshot);
    });
  }, [freshSnapshot, runMutation]);

  const updateLiability = useCallback(async (liability: Liability) => {
    await runMutation(async () => {
      const base = await freshSnapshot();
      const newLiabilities = base.liabilities.map(l => l.id === liability.id ? liability : l);
      const newSnapshot = { ...base, liabilities: newLiabilities };
      await saveNetWorthSnapshot(newSnapshot);
      setSnapshot(newSnapshot);
    });
  }, [freshSnapshot, runMutation]);

  const removeLiability = useCallback(async (id: string) => {
    await runMutation(async () => {
      const base = await freshSnapshot();
      const newLiabilities = base.liabilities.filter(l => l.id !== id);
      const newSnapshot = { ...base, liabilities: newLiabilities };
      await saveNetWorthSnapshot(newSnapshot);
      setSnapshot(newSnapshot);
    });
  }, [freshSnapshot, runMutation]);

  const totalAssets = snapshot?.assets.reduce((sum, a) => sum + a.value, 0) || 0;
  const totalLiabilities = snapshot?.liabilities.reduce((sum, l) => sum + l.value, 0) || 0;
  const netWorth = totalAssets - totalLiabilities;

  return {
    snapshot,
    loading,
    error,
    addAsset, 
    updateAsset, 
    removeAsset, 
    addLiability, 
    updateLiability, 
    removeLiability,
    totalAssets,
    totalLiabilities,
    netWorth
  };
}

// Subscriptions
export function useSubscriptions() {
  const [subscriptions, setSubscriptions] = useState<ExpenseEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const reqSeq = useRequestSeq();

  const load = useCallback(() => {
    const mySeq = ++reqSeq.current;
    (async () => {
      try {
        const allExpenses = await getExpenses();
        if (reqSeq.current !== mySeq) return;
        const subs = allExpenses.filter(e => e.category === 'subscriptions' && e.isRecurring);
        setSubscriptions(subs);
        setError(null);
        setLoading(false);
      } catch (e) {
        if (reqSeq.current !== mySeq) return;
        setError(e instanceof Error ? e : new Error(String(e)));
        setLoading(false);
      }
    })();
  }, [reqSeq]);

  useEffect(() => {
    load();
  }, [load]);

  useDatabaseListener(load, EXPENSES_STORES);

  const add = useCallback(async (sub: Omit<ExpenseEntry, 'id'>) => {
    const newSub = { ...sub, id: generateId(), category: 'subscriptions' as const, isRecurring: true };
    await addExpense(newSub);
    setSubscriptions(prev => [newSub, ...prev]);
  }, []);

  const update = useCallback(async (sub: ExpenseEntry) => {
    await updateExpense(sub);
    setSubscriptions(prev => prev.map(s => s.id === sub.id ? sub : s));
  }, []);

  const remove = useCallback(async (id: string) => {
    if (await runSharedDelete('expenses', id, () => deleteExpense(id))) return;
    setSubscriptions(prev => prev.filter(s => s.id !== id));
  }, []);

  return { subscriptions, loading, error, add, update, remove };
}

// Emergency Fund
export function useEmergencyFund() {
  const [fund, setFund] = useState<{ targetAmount: number; currentAmount: number }>({ targetAmount: 0, currentAmount: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const reqSeq = useRequestSeq();

  const load = useCallback(() => {
    const mySeq = ++reqSeq.current;
    (async () => {
      try {
        const goals = await getAllSavingsGoals();
        if (reqSeq.current !== mySeq) return;
        const emergencyGoal = goals.find(g => g.category === 'emergency');
        if (emergencyGoal) {
          setFund({ targetAmount: emergencyGoal.targetAmount, currentAmount: emergencyGoal.currentAmount });
        } else {
          setFund({ targetAmount: 50000, currentAmount: 0 });
        }
        setError(null);
        setLoading(false);
      } catch (e) {
        if (reqSeq.current !== mySeq) return;
        setError(e instanceof Error ? e : new Error(String(e)));
        setLoading(false);
      }
    })();
  }, [reqSeq]);

  useEffect(() => {
    load();
  }, [load]);

  useDatabaseListener(load, SAVINGS_GOALS_STORES);

  const update = useCallback(async (updates: { targetAmount?: number; currentAmount?: number }) => {
    const goals = await getAllSavingsGoals();
    const emergencyGoal = goals.find(g => g.category === 'emergency');
    
    if (!emergencyGoal) {
      // Create new emergency fund goal
      const newGoal: SavingsGoal = {
        id: generateId(),
        name: 'Emergency Fund',
        targetAmount: updates.targetAmount ?? 50000,
        currentAmount: updates.currentAmount ?? 0,
        category: 'emergency',
      };
      await addSavingsGoal(newGoal);
      setFund({ targetAmount: newGoal.targetAmount, currentAmount: newGoal.currentAmount });
    } else {
      const updatedGoal = { 
        ...emergencyGoal, 
        targetAmount: updates.targetAmount ?? emergencyGoal.targetAmount,
        currentAmount: updates.currentAmount ?? emergencyGoal.currentAmount
      };
      await updateSavingsGoal(updatedGoal);
      setFund({ targetAmount: updatedGoal.targetAmount, currentAmount: updatedGoal.currentAmount });
    }
  }, []);

  return { fund, loading, error, update };
}

// Debt Payoff
export function useDebtPayoff() {
  const [debts, setDebts] = useState<Debt[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const reqSeq = useRequestSeq();

  const load = useCallback(() => {
    const mySeq = ++reqSeq.current;
    getAllDebts().then(d => {
      if (reqSeq.current !== mySeq) return;
      setDebts(d);
      setError(null);
      setLoading(false);
    }).catch((e: unknown) => {
      if (reqSeq.current !== mySeq) return;
      setError(e instanceof Error ? e : new Error(String(e)));
      setLoading(false);
    });
  }, [reqSeq]);

  useEffect(() => {
    load();
  }, [load]);

  useDatabaseListener(load, DEBTS_STORES);

  const add = useCallback(async (debt: Debt) => {
    await addDebt(debt);
    setDebts(prev => [...prev, debt]);
  }, []);

  const update = useCallback(async (debt: Debt) => {
    await updateDebt(debt);
    setDebts(prev => prev.map(d => d.id === debt.id ? debt : d));
  }, []);

  const remove = useCallback(async (id: string) => {
    if (await runSharedDelete('debts', id, () => deleteDebt(id))) return;
    setDebts(prev => prev.filter(d => d.id !== id));
  }, []);

  return { debts, loading, error, add, update, remove };
}

// Cash Flow Forecast
export function useCashFlowForecast() {
  const [forecast, setForecast] = useState<{ thirtyDays: number; sixtyDays: number; ninetyDays: number }>({ thirtyDays: 0, sixtyDays: 0, ninetyDays: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const reqSeq = useRequestSeq();

  const load = useCallback(() => {
    const mySeq = ++reqSeq.current;
    (async () => {
      try {
        const [budgets, profile] = await Promise.all([getAllBudgets(), getWizardProfile()]);
        const monthlyIncome = profile?.answers?.income ?? (budgets.find(b => b.category === 'savings')?.monthlyLimit || 0);
        const monthlyExpenses = budgets.reduce((sum, b) => sum + b.monthlyLimit, 0) - (budgets.find(b => b.category === 'savings')?.monthlyLimit || 0);
        const monthlyNet = monthlyIncome - monthlyExpenses;
        if (reqSeq.current !== mySeq) return;
        setForecast({
          thirtyDays: monthlyNet,
          sixtyDays: monthlyNet * 2,
          ninetyDays: monthlyNet * 3,
        });
        setError(null);
        setLoading(false);
      } catch (e) {
        if (reqSeq.current !== mySeq) return;
        setError(e instanceof Error ? e : new Error(String(e)));
        setLoading(false);
      }
    })();
  }, [reqSeq]);

  useEffect(() => {
    load();
  }, [load]);

  useDatabaseListener(load, FORECAST_STORES);

  return { forecast, loading, error };
}