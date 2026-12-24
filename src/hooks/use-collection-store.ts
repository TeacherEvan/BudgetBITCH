// src/hooks/use-collection-store.ts
// One load/listen/sort/error engine for every list-backed local-DB hook.
'use client';

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { useDatabaseListener, useRequestSeq } from './db-listener';
import { getActiveSharedDeleteGuard } from '@/components/shared-board/shared-delete-guard-provider';
import type { PendingStore } from './use-shared-delete-guard';
import { notify } from '@/lib/ui/notice';

export interface CollectionStore<T> {
  items: T[];
  setItems: Dispatch<SetStateAction<T[]>>;
  loading: boolean;
  error: Error | null;
  reload: () => void;
}

/**
 * Shared engine for `useExpenses`-style hooks: loads once, re-loads on board
 * change events, drops stale responses via a request sequence, and surfaces
 * load errors instead of pretending `loading:false` means success.
 */
export function useCollectionStore<T>(
  load: () => Promise<T[]>,
  stores: readonly string[],
  sort?: (a: T, b: T) => number,
): CollectionStore<T> {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const reqSeq = useRequestSeq();

  const reload = useCallback(() => {
    const mySeq = ++reqSeq.current;
    load()
      .then((list) => {
        if (reqSeq.current !== mySeq) return;
        setItems(sort ? [...list].sort(sort) : list);
        setError(null);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (reqSeq.current !== mySeq) return;
        setError(e instanceof Error ? e : new Error(String(e)));
        setLoading(false);
      });
  }, [load, sort, reqSeq]);

  useEffect(() => {
    reload();
  }, [reload]);

  useDatabaseListener(reload, stores);

  return { items, setItems, loading, error, reload };
}

/**
 * Two-party consent for shared boards: if the active board is shared, raise a
 * server-side delete request and let the partner approve; otherwise run the
 * local delete. Returns true when the delete was deferred to the guard.
 */
export async function runSharedDelete(
  store: PendingStore,
  id: string,
  localDelete: () => Promise<void>,
): Promise<boolean> {
  const guard = getActiveSharedDeleteGuard();
  if (guard?.isShared) {
    try {
      await guard.requestDelete(store, id);
      notify('Delete sent to your partner for approval.', 'info');
      return true;
    } catch (e) {
      console.error('Shared delete request failed:', e);
      notify('Failed to send delete request to partner.', 'error');
      throw e;
    }
  }
  await localDelete();
  return false;
}
