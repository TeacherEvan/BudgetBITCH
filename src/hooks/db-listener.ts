// src/hooks/db-listener.ts
// Shared primitives for re-fetching local-DB state when the board changes.
'use client';

import { useEffect, useRef } from 'react';
import { BOARD_CHANGED_EVENT, type BoardChangedDetail } from '@/lib/types/budget';

/**
 * Register a window event listener that re-fetches local DB state whenever the
 * local board data changes (partner sync pulls, account switches). When
 * `relevantStores` is given, unrelated local writes are ignored.
 */
export function useDatabaseListener(callback: () => void, relevantStores?: readonly string[]) {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<BoardChangedDetail | undefined>).detail;
      if (
        relevantStores &&
        relevantStores.length > 0 &&
        detail?.source === 'local' &&
        Array.isArray(detail.stores) &&
        detail.stores.length > 0 &&
        !detail.stores.some((s) => relevantStores.includes(s))
      ) {
        return;
      }
      callback();
    };
    window.addEventListener(BOARD_CHANGED_EVENT, handler);
    return () => window.removeEventListener(BOARD_CHANGED_EVENT, handler);
  }, [callback, relevantStores]);
}

/**
 * Request-sequence guard: bump the counter per load; responses whose seq no
 * longer matches are stale and dropped.
 */
export function useRequestSeq() {
  return useRef(0);
}
