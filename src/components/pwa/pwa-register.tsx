'use client';

import { useEffect } from 'react';
import { registerSyncWorker, flushOfflineQueue } from '@/lib/convex/sync-snapshots';
import { requestPersistentStorage } from '@/lib/db/local-db';

// The Service Worker owns connectivity but the page owns the authenticated
// Convex client, so background `sync` / `periodicsync` events message this
// handler to drain the offline snapshot queue.
function handleServiceWorkerMessage(event: MessageEvent) {
  const data = event.data;
  if (data?.type === 'TRIGGER_FLUSH') {
    void flushOfflineQueue();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('budgetbitch:flushQueues'));
    }
  }
}

export function PWARegister() {
  useEffect(() => {
    registerSyncWorker();
    void requestPersistentStorage();
    // Browsers/webviews without Service Worker support (or insecure contexts)
    // have no usable `navigator.serviceWorker`; touching it would crash the
    // root tree. Presence of the property alone is not enough (it can be
    // defined yet undefined).
    const serviceWorker = navigator.serviceWorker;
    if (!serviceWorker) return;
    serviceWorker.addEventListener('message', handleServiceWorkerMessage);
    return () => {
      serviceWorker.removeEventListener('message', handleServiceWorkerMessage);
    };
  }, []);

  return null;
}
