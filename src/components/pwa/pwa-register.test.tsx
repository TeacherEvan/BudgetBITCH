// src/components/pwa/pwa-register.test.tsx
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { PWARegister } from './pwa-register';

vi.mock('@/lib/convex/sync-snapshots', () => ({
  registerSyncWorker: vi.fn(),
  flushOfflineQueue: vi.fn(),
}));

vi.mock('@/lib/db/local-db', () => ({
  requestPersistentStorage: vi.fn(),
}));

describe('PWARegister', () => {
  it('mounts without throwing when the browser has no serviceWorker', () => {
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
    Object.defineProperty(navigator, 'serviceWorker', {
      value: undefined,
      configurable: true,
    });

    try {
      expect(() => render(<PWARegister />)).not.toThrow();
    } finally {
      if (descriptor) {
        Object.defineProperty(navigator, 'serviceWorker', descriptor);
      } else {
        delete (navigator as unknown as Record<string, unknown>).serviceWorker;
      }
    }
  });
});
