// lib/convex/sync-snapshots.ts
'use client';

import { ConvexReactClient } from 'convex/react';
import {
  getWizardProfile,
  getExpenses,
  getAllBudgets,
  getLatestNetWorthSnapshot,
  getCriticalExpenseCommitment,
  getDB,
  USER_DATA_STORES,
  RESET_TOMBSTONE_KEY,
  notifyBoardChanged,
} from '@/lib/db/local-db';
import { calculateNetWorthBaseline } from '@/lib/utils/budget-calculator';
import { toISODate } from '@/lib/utils/date';
import type { WizardProfile } from '@/lib/types/budget';
import { api } from '../../../convex/_generated/api';
import { getCurrentAccountId } from '@/lib/db/accountStorage';
import { compactQueueByDateDetailed, backoffWithJitter } from './sync-queue-compaction';
import { convex as sharedConvexClient } from '@/components/providers/convex-client-provider';

// C5: strict WebViews can throw SecurityError on ANY localStorage access.
function safeLocalStorageGet(key: string): string | null {
  try {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function getConvexClient(): ConvexReactClient | null {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url || (!url.startsWith('http:') && !url.startsWith('https:'))) {
    return null;
  }
  return sharedConvexClient;
}

function hasAuthToken(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.includes('convexAuthJWT')) {
        const val = safeLocalStorageGet(k);
        if (val && val !== 'null' && val !== 'undefined' && val.trim().length > 10) {
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

interface SyncSnapshotTotals {
  income: number;
  expenses: number;
  savings: number;
  netWorth?: number;
}

interface SyncSnapshotArgs {
  wizardProfile: WizardProfile | null;
  totals: SyncSnapshotTotals;
  criticalExpenseCommitment?: {
    expenseKey: string;
    estimatedMonthlyCost: number;
    status: string;
    compoundProjection: {
      oneYear: number;
      fiveYears: number;
      tenYears: number;
    };
  };
  fullBackupData?: Record<string, unknown[]>;
  storeCounts?: Record<string, number>;
}

export interface GatherResult {
  accountId: string;
  wizardProfile: WizardProfile | null;
  totals: SyncSnapshotTotals;
  criticalExpenseCommitment?: SyncSnapshotArgs['criticalExpenseCommitment'];
  fullBackupData?: Record<string, unknown[]>;
  storeCounts?: Record<string, number>;
}

/** Shape accepted by restoreFromCloudSnapshot; only the backup payload is needed. */
export interface CloudSnapshot {
  accountId?: string;
  fullBackupData?: Record<string, unknown[]>;
}

// Single source of truth for the daily snapshot payload. Previously duplicated
// in both the try and catch branches of syncDailySnapshot (C3).
export async function gatherSnapshotData(): Promise<GatherResult> {
  const profile = await getWizardProfile();
  const budgets = await getAllBudgets();
  const expensesList = await getExpenses();
  const latestNetWorth = await getLatestNetWorthSnapshot();
  // F28: bucket by LOCAL calendar date (the same clock the expense dates use),
  // not the UTC date — otherwise a snapshot shortly after local midnight lands
  // in yesterday's (or last month's) bucket.
  const today = toISODate(new Date());
  const currentMonth = today.slice(0, 7); // 'YYYY-MM'
  const criticalExpense = await getCriticalExpenseCommitment(currentMonth);

  // Calculate income: wizard profile income, or fallback to budget limit for
  // savings, or default 50000. `??` (not `||`) so a legitimate 0 income is not
  // silently reported as 50000.
  const income =
    profile?.answers?.income ??
    budgets.find((b) => b.category === 'savings')?.monthlyLimit ??
    50000;

  // Calculate expenses: sum of all expenses logged this month
  const currentMonthExpenses = expensesList.filter((e) => e.date && e.date.startsWith(currentMonth));
  const expenses = currentMonthExpenses.reduce((sum, e) => sum + e.amount, 0);

  // Calculate savings: income - expenses (must be >= 0)
  const savings = Math.max(0, income - expenses);

  // Net worth: latest snapshot net worth, or baseline derived from profile, or 0
  let netWorth = 0;
  if (latestNetWorth) {
    const assetsTotal = latestNetWorth.assets?.reduce((sum, a) => sum + a.value, 0) || 0;
    const liabilitiesTotal = latestNetWorth.liabilities?.reduce((sum, l) => sum + l.value, 0) || 0;
    netWorth = assetsTotal - liabilitiesTotal;
  } else if (profile) {
    const baseline = calculateNetWorthBaseline(profile);
    netWorth = baseline.assets - baseline.liabilities;
  }

  const totals: SyncSnapshotTotals = { income, expenses, savings, netWorth };

  const criticalExpenseCommitment = criticalExpense
    ? {
        expenseKey: criticalExpense.expenseKey,
        estimatedMonthlyCost: criticalExpense.estimatedMonthlyCost,
        status: criticalExpense.status,
        compoundProjection: {
          oneYear: criticalExpense.compoundProjection.oneYear,
          fiveYears: criticalExpense.compoundProjection.fiveYears,
          tenYears: criticalExpense.compoundProjection.tenYears,
        },
      }
    : undefined;

  // Gather full backup data from all local IndexedDB stores
  const fullBackupData: Record<string, unknown[]> = {};
  const storeCounts: Record<string, number> = {};
  
  try {
    const db = await getDB();
    for (const storeName of USER_DATA_STORES) {
      if (!db.objectStoreNames || db.objectStoreNames.contains(storeName)) {
        const list = await db.getAll(storeName);
        fullBackupData[storeName] = list;
        storeCounts[storeName] = list.length;
      }
    }
    if (!db.objectStoreNames || db.objectStoreNames.contains('settings')) {
      const settingsList = await db.getAll('settings');
      fullBackupData['settings'] = settingsList;
      storeCounts['settings'] = settingsList.length;
    }
  } catch (err) {
    console.error('Failed to gather full stores for backup snapshot:', err);
  }

  // Keep the backup under Convex's 1MB document limit (see capBackup).
  const cappedBackup = capBackup(fullBackupData);
  const recomputedCounts: Record<string, number> = {};
  for (const [k, v] of Object.entries(cappedBackup)) {
    if (Array.isArray(v)) recomputedCounts[k] = v.length;
  }

  return {
    accountId: await getCurrentAccountId(),
    wizardProfile: profile || null,
    totals,
    criticalExpenseCommitment,
    fullBackupData: cappedBackup,
    storeCounts: recomputedCounts,
  };
}

function sanitizeForConvex<T>(obj: T): T {
  if (obj === undefined || obj === null) return obj;
  return JSON.parse(JSON.stringify(obj));
}

// Convex caps each document at ~1MB. fullBackupData is the entire serialized
// IndexedDB, which for heavy users blows past that limit — the insert then
// throws "document too large" as a bare Server Error, and because the offline
// queue only deletes items on success, the same oversized payload re-flushes
// forever. Cap the backup to a safe budget; if it exceeds, drop the oldest
// records (per store) until it fits. storeCounts is recomputed from the
// surviving records so the cloud metadata stays honest.
const MAX_BACKUP_BYTES = 900 * 1024;

function byteLength(obj: unknown): number {
  return new TextEncoder().encode(JSON.stringify(obj)).length;
}

export function capBackup(
  fullBackupData: Record<string, unknown[]>,
  maxBytes: number = MAX_BACKUP_BYTES
): Record<string, unknown[]> {
  const size = byteLength(fullBackupData);
  if (size <= maxBytes) return fullBackupData;

  console.warn(
    `[Sync] Full backup is ${(size / 1024).toFixed(0)}KB (cap ${maxBytes / 1024}KB); trimming oldest records per store.`
  );
  const capped: Record<string, unknown[]> = { ...fullBackupData };
  let current = size;
  // Progressively keep only the most recent half of the largest store.
  while (current > maxBytes) {
    const stores = Object.keys(capped).filter((k) => Array.isArray(capped[k]) && capped[k].length > 1);
    if (stores.length === 0) break;
    const largest = stores.reduce((a, b) => (capped[a].length >= capped[b].length ? a : b));
    const arr = capped[largest];
    if (!Array.isArray(arr) || arr.length <= 1) break;
    // Sort chronologically by date/createdAt/month before slicing so recent expenses are never discarded
    const sorted = [...arr].sort((a, b) => {
      const recA = a as { date?: string; entryDate?: string; createdAt?: string; month?: string };
      const recB = b as { date?: string; entryDate?: string; createdAt?: string; month?: string };
      const keyA = recA.date ?? recA.entryDate ?? recA.createdAt ?? recA.month ?? '';
      const keyB = recB.date ?? recB.entryDate ?? recB.createdAt ?? recB.month ?? '';
      return String(keyA).localeCompare(String(keyB));
    });
    // Keep the chronologically newest half
    capped[largest] = sorted.slice(Math.ceil(sorted.length / 2));
    current = byteLength(capped);
  }
  return capped;
}

export async function syncDailySnapshot(): Promise<{ success: boolean; date: string }> {
  const today = toISODate(new Date());
  // Single-flight guard: the debounced auto-backup (account-sync-mount) can fire
  // at the same time as a manual "Sync Now" press or wizard completion; drop the
  // second concurrent entry so we don't gather + push the snapshot twice.
  if (isSyncingDaily) return { success: false, date: today };
  isSyncingDaily = true;

  let syncArgs: GatherResult | null = null;
  try {
    syncArgs = sanitizeForConvex(await gatherSnapshotData());

    const convex = getConvexClient();
    if (!convex) {
      console.debug('Convex is not configured. Queueing snapshot offline.');
      await queueOfflineSnapshot(syncArgs);
      return { success: false, date: today };
    }

    if (!hasAuthToken()) {
      console.debug('User is not authenticated yet. Queueing snapshot offline.');
      await queueOfflineSnapshot(syncArgs);
      return { success: false, date: today };
    }

    await convex.mutation(api.snapshots.upsertDailySnapshot, syncArgs);
    return { success: true, date: today };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (errorMessage.includes("Authentication required") || errorMessage.includes("Authentication") || errorMessage.includes("Unauthenticated")) {
      console.debug('User is not authenticated yet. Queueing snapshot offline.');
    } else {
      console.error('Sync failed:', error);
    }
    // Queue the snapshot offline so it can retry once connectivity returns.
    try {
      const payloadToQueue = syncArgs ?? sanitizeForConvex(await gatherSnapshotData());
      await queueOfflineSnapshot(payloadToQueue);
    } catch (queueErr) {
      console.error('Failed to queue offline snapshot:', queueErr);
    }

    return { success: false, date: today };
  } finally {
    isSyncingDaily = false;
  }
}

// Service Worker registration
export function registerSyncWorker() {
  if (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    // Property presence alone is not enough — it can be defined yet undefined
    // in browsers/webviews without Service Worker support.
    Boolean(navigator.serviceWorker) &&
    // In-app webviews (LINE, WhatsApp, etc.) often break the SW + cookie auth;
    // skip registration there to avoid hijacked fetches and stale shells.
    !/Line\/|WhatsApp|FBAN|FBAV|Instagram|LinkedInApp|Telegram/i.test(
      navigator.userAgent,
    )
  ) {
    navigator.serviceWorker.register('/sw.js').then((registration) => {
      console.debug('SW registered:', registration.scope);
      
      // Request periodic sync if supported
      if ('periodicSync' in registration) {
        interface PeriodicSyncManager {
          register(tag: string, options?: { minInterval?: number }): Promise<void>;
        }
        const periodicSync = (registration as ServiceWorkerRegistration & {
          periodicSync: PeriodicSyncManager;
        }).periodicSync;
        periodicSync.register('daily-snapshot', {
          minInterval: 24 * 60 * 60 * 1000,
        }).catch((err: unknown) => {
          console.debug('Periodic sync not available:', err);
        });
      }
    }).catch((err) => {
      console.error('SW registration failed:', err);
    });
  }
}

// Offline queue for when user is offline (using IndexedDB to avoid localStorage quota limits)
export async function getOfflineQueueCount(): Promise<number> {
  if (typeof window === 'undefined') return 0;
  try {
    const db = await getDB();
    return await db.count('syncQueue');
  } catch (err) {
    console.error('Failed to get offline queue count from IndexedDB:', err);
    return 0;
  }
}

export async function queueOfflineSnapshot(data: SyncSnapshotArgs) {
  if (typeof window === 'undefined') return;
  
  const cleanData = sanitizeForConvex(data);
  try {
    const db = await getDB();
    await db.add('syncQueue', {
      data: cleanData,
      timestamp: Date.now(),
      failCount: 0,
    });
  } catch (err) {
    console.error('Failed to queue offline snapshot in IndexedDB:', err);
  }
  
  // Try to sync immediately if online
  if (navigator.onLine) {
    await flushOfflineQueue();
  }
}

let isFlushingQueue = false;
// Single-flight guards for sibling sync paths (RELIABILITY_HARDENING_PLAN step 3):
// a debounced auto-backup + manual "Sync Now"/wizard-complete can race, and the
// latestSnapshot query can re-fire before the host effect's restoredSnapshotIdRef
// is set, so two near-simultaneous runs could both clear + overwrite local stores.
let isSyncingDaily = false;
let isRestoringSnapshot = false;

export async function flushOfflineQueue() {
  if (typeof window === "undefined" || isFlushingQueue) return;

  const convex = getConvexClient();
  if (!convex) {
    console.debug('Convex is not configured. Cannot flush offline queue.');
    return;
  }

  if (!hasAuthToken()) {
    console.debug('User is not authenticated yet. Postponing offline queue flush.');
    return;
  }

  isFlushingQueue = true;
  try {
    const db = await getDB();
    const days = compactQueueByDateDetailed(await db.getAll('syncQueue'));
    if (days.length === 0) return;

    // P0-C2: collect the winner AND every same-day row it supersedes, then
    // delete them together AFTER the uploads succeed. Deleting only the winner
    // left stale rows that replayed older snapshots on the next online event.
    const uploadedIds = new Set<number>();
    for (const day of days) {
      const item = day.winner;
      try {
        const cleanData = sanitizeForConvex(item.data);
        await convex.mutation(api.snapshots.upsertDailySnapshot, cleanData as never);
        if (item.id !== undefined) uploadedIds.add(item.id);
        for (const id of day.supersededIds) uploadedIds.add(id);
        console.debug('Flushed offline snapshot:', item.timestamp);
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        if (errorMessage.includes("Authentication required") || errorMessage.includes("Authentication") || errorMessage.includes("Unauthenticated")) {
          console.log('User is not authenticated yet. Postponing offline queue flush.');
          break;
        } else {
          console.error('Failed to flush offline snapshot:', error);
          // Permanently-failing items (e.g. a payload that exceeds Convex's
          // 1MB doc limit even after capping) would otherwise re-flush on every
          // online event forever. Track failures and drop after a few tries so
          // the queue can't wedge the app in an infinite error loop.
          const fails = ((item as { failCount?: number }).failCount ?? 0) + 1;
          if (item.id !== undefined && fails >= 3) {
            // Drop the winner AND the same-day rows it superseded. Leaving the
            // older siblings behind would replay them on the next online event
            // and overwrite the cloud snapshot with stale data.
            const tx = db.transaction('syncQueue', 'readwrite');
            await tx.store.delete(item.id);
            for (const id of day.supersededIds) {
              await tx.store.delete(id);
            }
            await tx.done;
            console.warn(`Dropped permanently-failing offline snapshot after ${fails} attempts.`);
          } else if (item.id !== undefined) {
            await db.put('syncQueue', { ...item, failCount: fails });
            // Back off before the next online-event retry so we don't hammer
            // the server at a fixed cadence; full jitter spreads concurrent flushes.
            await new Promise((r) => setTimeout(r, backoffWithJitter(fails - 1)));
          }
        }
      }
    }

    if (uploadedIds.size > 0) {
      const tx = db.transaction('syncQueue', 'readwrite');
      for (const id of uploadedIds) {
        await tx.store.delete(id);
      }
      await tx.done;
    }
  } catch (err) {
    console.error('Failed to read syncQueue from IndexedDB:', err);
  } finally {
    isFlushingQueue = false;
  }
}

// Listen for online/offline events
if (typeof window !== 'undefined') {
  window.addEventListener('online', flushOfflineQueue);
}

/**
 * Restores local IndexedDB stores from a Convex cloud snapshot payload.
 */
export async function restoreFromCloudSnapshot(
  snapshot: CloudSnapshot,
  opts: { force?: boolean } = {}
): Promise<boolean> {
  if (!snapshot || !snapshot.fullBackupData) {
    console.warn('[Sync] Cannot restore: Snapshot contains no backup data');
    return false;
  }

  // Honor the "Reset all data" tombstone. A reset wipes local stores but the
  // cloud snapshot can still carry the deleted data; without this guard the
  // auto-restore (AccountSyncMount) would silently re-inject the very entries
  // the user just wiped. Centralize the check HERE so the auto path is always
  // protected. The manual "Restore from cloud" button passes force:true — it is
  // an explicit user choice to recover data, so it may override the tombstone.
  const resetAt = Number(safeLocalStorageGet(RESET_TOMBSTONE_KEY) || '0');
  const snapshotTime = (snapshot as { createdAt?: number }).createdAt ?? 0;
  if (!opts.force && resetAt > 0 && snapshotTime > 0 && snapshotTime <= resetAt) {
    console.log('[Sync] Skipping cloud restore: snapshot predates last reset.');
    return false;
  }
  // Single-flight guard: the latestSnapshot query can re-fire (the host effect's
  // restoredSnapshotIdRef is set only AFTER this resolves), so two near-simultaneous
  // runs could both clear + overwrite the local stores. Drop the second concurrent
  // entry; the in-flight restore already covers it.
  if (isRestoringSnapshot) return false;
  isRestoringSnapshot = true;
  try {
    const db = await getDB();
    const backup = snapshot.fullBackupData;

    // N7: repointing the active account is ONLY valid for an explicit manual
    // restore (force:true). Auto-restore must never hijack the active board —
    // AccountSyncMount already refuses mismatched snapshots before calling us,
    // but keep the defensive guard here too.
    if (snapshot.accountId) {
      const activeId = await getCurrentAccountId();
      if (activeId !== snapshot.accountId) {
        if (!opts.force) {
          console.log('[Sync] Skipping auto-restore: snapshot belongs to another account.');
          return false;
        }
        try {
          const { stashCurrentAccount, setCurrentAccountId } =
            await import('@/lib/db/accountStorage');
          await stashCurrentAccount(activeId);
          await setCurrentAccountId(snapshot.accountId);
        } catch (e) {
          console.warn('[Sync] Account-aware restore bookkeeping failed; restoring into active stores only:', e);
        }
      }
    }

    // Clear and restore each store in a single atomic transaction
    const allStores = [...USER_DATA_STORES, 'settings'] as const;
    const activeStores = db.objectStoreNames
      ? allStores.filter((store) => db.objectStoreNames.contains(store))
      : [...allStores];

    const now = Date.now();
    const snapshotTs = (snapshot as { createdAt?: number }).createdAt;
    const pendingWrites: Array<{ store: string; key: string; timestamp: number }> = [];

    const wantLocalWrites = db.objectStoreNames.contains('localWrites');
    if (activeStores.length > 0) {
      const tx = db.transaction(
        wantLocalWrites ? [...activeStores, 'localWrites'] : [...activeStores],
        'readwrite',
      );
      for (const store of activeStores) {
        await tx.objectStore(store).clear();
      }

      if (wantLocalWrites) {
        const lwStore = tx.objectStore('localWrites');
        // Clear stale localWrites entries for restored stores before stamping restored keys
        // so deleted pre-restore keys do not emit phantom LWW tombstones.
        const syncedRestoreStores = new Set<string>([...allStores]);
        let cursor = await lwStore.openCursor();
        while (cursor) {
          const keyStr = String(cursor.key);
          const colonIdx = keyStr.indexOf(':');
          if (colonIdx !== -1) {
            const storeName = keyStr.slice(0, colonIdx);
            if (syncedRestoreStores.has(storeName)) {
              await cursor.delete();
            }
          }
          cursor = await cursor.continue();
        }
      }

      for (const store of allStores) {
        const items = backup[store];
        if (Array.isArray(items)) {
          const storeObj = tx.objectStore(store);
          for (const item of items) {
            // wizardProfile & settings have no keyPath; restore under their
            // fixed 'current' key so the app (which only reads 'current') sees them.
            // C5: these stores have NO keyPath. A legacy payload may still
            // carry an `id` field, but passing it to put() without the fixed
            // 'current' key raises DataError and aborts the whole restore.
            if (
              (store === 'wizardProfile' || store === 'settings') &&
              item && typeof item === 'object'
            ) {
              const payloadTs = (item as Record<string, unknown>)?.updatedAt as number | undefined;
              const hasPayloadTs = typeof payloadTs === 'number' && Number.isFinite(payloadTs) && payloadTs > 0;
              const ts = hasPayloadTs
                ? payloadTs
                : Math.min(now, typeof snapshotTs === 'number' && Number.isFinite(snapshotTs) && snapshotTs > 0 ? snapshotTs : 1);
              await storeObj.put(item as never, 'current' as never);
              pendingWrites.push({ store, key: 'current', timestamp: ts });
            } else {
              await storeObj.put(item as never);
              const rec = item as Record<string, unknown>;
              const key =
                store === 'budgets' ? (rec?.category as string) :
                store === 'netWorthSnapshots' ? (rec?.date as string) :
                store === 'criticalExpenseCommitments' ? (rec?.month as string) :
                (rec?.id as string);
              if (key) {
                // Preserve the snapshot/payload's own timestamp instead of
                // Math.max(now, payloadTs) so restoring an older snapshot does
                // not clobber newer partner edits on shared boards unless intended.
                const payloadTs = rec?.updatedAt as number | undefined;
                const hasPayloadTs = typeof payloadTs === 'number' && Number.isFinite(payloadTs) && payloadTs > 0;
                const ts = hasPayloadTs
                  ? payloadTs
                  : Math.min(now, typeof snapshotTs === 'number' && Number.isFinite(snapshotTs) && snapshotTs > 0 ? snapshotTs : 1);
                pendingWrites.push({ store, key: String(key), timestamp: ts });
              }
            }
          }
        }
      }
      // Write the localWrites stamps INSIDE the same transaction so the
      // restore is one atomic unit (data + timestamps together).
      if (wantLocalWrites && pendingWrites.length > 0) {
        const lwStore = tx.objectStore('localWrites');
        for (const w of pendingWrites) {
          await lwStore.put(w.timestamp, `${w.store}:${w.key}`);
        }
      }
      await tx.done;
    }
    notifyBoardChanged('local');
    console.log('[Sync] Database restored successfully from cloud snapshot');
    return true;
  } catch (err) {
    console.error('Failed to restore from cloud snapshot:', err);
    return false;
  } finally {
    isRestoringSnapshot = false;
  }
}