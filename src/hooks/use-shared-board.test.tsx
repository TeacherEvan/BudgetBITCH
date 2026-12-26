// hooks/use-shared-board.test.tsx
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import { BOARD_CHANGED_EVENT } from '@/lib/types/budget';
import { clearAllData, addExpense, getExpenses } from '@/lib/db/local-db';
import { saveLocalAccount, setCurrentAccountId } from '@/lib/db/accountStorage';
import type { ExpenseEntry } from '@/lib/types/budget';

// Control the values the hook reads from useQuery.
let queryResults: Record<string, unknown> = {};
const pushBoard = vi.fn(async () => ({ success: true, applied: true }));
const resolveShareCode = vi.fn(async () => ({ exists: true, displayName: null }));

vi.mock('@convex-dev/auth/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
}));

vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useConvex: () => ({
    query: async () =>
      resolveShareCode(),
  }),
  useMutation: () => {
    // Convex returns stable references across renders; return a stable mock.
    // For this hook test only pushBoard is asserted, so all slots reuse it.
    return pushBoard;
  },
  useQuery: (_ref: unknown, args: unknown) => {
    const isBoard = args !== null && typeof args === 'object' && 'boardId' in (args as object);
    const isSkip = args === 'skip';
    if (!isBoard && !isSkip) {
      return queryResults.getMyProfile ?? null;
    }
    return queryResults.getBoard ?? null;
  },
}));

import { useSharedBoard, drainBoardQueue, type QueuedPush } from './use-shared-board';

function HookProbe() {
  useSharedBoard();
  return null;
}



function makeExpense(id: string, amount = 100): ExpenseEntry {
  return {
    id,
    date: '2026-07-21',
    category: 'food',
    merchant: 'Starbucks',
    amount,
    source: 'manual',
  };
}

type FixtureBoard = {
  boardId: string;
  updatedAt: number;
  data: Record<string, { value: unknown; updatedAt: number }> | null;
  _id?: string;
  memberA?: string;
  memberB?: string;
  updatedBy?: string;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  queryResults = {
    getMyProfile: { shareCode: 'ABCD1234', displayName: null, linkedBoardId: null },
    getBoard: null,
  };
  pushBoard.mockClear();
  resolveShareCode.mockClear();
  await clearAllData();
  localStorage.clear();
});

describe('useSharedBoard', () => {
  it('pulls a newer remote board into local storage', async () => {
    const localExp = makeExpense('exp-1', 100);
    await addExpense(localExp);
    const expenses = await getExpenses();
    expect(expenses.find(e => e.id === 'exp-1')?.amount).toBe(100);

    const result = render(<HookProbe />);

    const remoteBoard: FixtureBoard = {
      _id: 'b1',
      boardId: 'board_1',
      memberA: 'u1',
      memberB: 'u2',
      data: {
        'expenses:exp-1': {
          value: { ...makeExpense('exp-1', 999) },
          updatedAt: Date.now() + 5_000_000,
        },
      },
      updatedAt: Date.now() + 5_000_000,
      updatedBy: 'u2',
    };

    await act(async () => {
      queryResults = {
        getMyProfile: { shareCode: 'ABCD1234', displayName: null, linkedBoardId: 'board_1' },
        getBoard: remoteBoard,
      };
      result.rerender(<HookProbe />);
      await sleep(50);
    });

    await waitFor(async () => {
      const local = await getExpenses();
      expect(local.find(e => e.id === 'exp-1')?.amount).toBe(999);
    });
  });

  it('debounces rapid local edits into a single push', async () => {
    queryResults = {
      getMyProfile: { shareCode: 'ABCD1234', displayName: null, linkedBoardId: 'board_1' },
      getBoard: { boardId: 'board_1', updatedAt: 100, data: null } as FixtureBoard,
    };
    render(<HookProbe />);

    await act(async () => {
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
      await sleep(1000);
    });

    expect(pushBoard).toHaveBeenCalledTimes(1);
    const firstCall = (pushBoard.mock.calls[0] as unknown[])[0] as { boardId: string };
    expect(firstCall.boardId).toBe('board_1');
  });

  it('queues an offline edit to localStorage instead of pushing', async () => {
    queryResults = {
      getMyProfile: { shareCode: 'ABCD1234', displayName: null, linkedBoardId: 'board_1' },
      getBoard: { boardId: 'board_1', updatedAt: 100, data: null } as FixtureBoard,
    };
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });

    render(<HookProbe />);

    await act(async () => {
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
      await sleep(1000);
    });

    expect(pushBoard).not.toHaveBeenCalled();
    const queue = JSON.parse(localStorage.getItem('budgetbitch:boardQueue') || '[]');
    expect(queue).toHaveLength(1);

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await sleep(50);
    });
    expect(pushBoard).toHaveBeenCalledTimes(1);
  });

  it('does NOT push edits when active account board does not match the couple board', async () => {
    // Seed a different active board in local accounts
    await saveLocalAccount({
      accountId: 'another_account',
      umbrella: 'family',
      name: 'Family',
      boardId: 'board_different',
      inviteCode: null,
      role: 'owner',
      hasLocalData: true,
    });
    await setCurrentAccountId('another_account');

    queryResults = {
      getMyProfile: { shareCode: 'ABCD1234', displayName: null, linkedBoardId: 'board_1' },
      getBoard: { boardId: 'board_1', updatedAt: 100, data: null } as FixtureBoard,
    };
    render(<HookProbe />);

    // Let the active account checks complete
    await act(async () => {
      await sleep(50);
    });

    await act(async () => {
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
      await sleep(1000);
    });

    // Should NOT push since active board ('board_different') !== couple board ('board_1')
    expect(pushBoard).not.toHaveBeenCalled();
  });

  // N4: an unlinked board must never erase the offline queue.
  it('drainBoardQueue keeps the entire queue when boardId is null', async () => {
    const queue = [{ data: { 'expenses:x': { value: null, updatedAt: 1 } }, updatedAt: 1 }];
    const push = vi.fn(async () => ({ applied: true }));
    const result = await drainBoardQueue(queue, null, push);

    expect(result.remaining).toEqual(queue);
    expect(result.applied).toEqual([]);
    expect(push).not.toHaveBeenCalled();
  });

  it('drainBoardQueue never replays an old board snapshot onto a different board', async () => {
    const queue: QueuedPush[] = [
      { data: { 'expenses:x': { value: 1, updatedAt: 1 } }, updatedAt: 1, boardId: 'board_old' },
      { data: { 'expenses:y': { value: 2, updatedAt: 2 } }, updatedAt: 2, boardId: 'board_new' },
    ];
    const push = vi.fn(async () => ({ applied: true }));
    const result = await drainBoardQueue(queue, 'board_new', push);

    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(queue[1], 'board_new');
    expect(result.remaining).toEqual([queue[0]]);
  });

  it('keeps queued pushes across an unlink/reload and flushes when the board is relinked', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const linked = {
      getMyProfile: { shareCode: 'ABCD1234', displayName: null, linkedBoardId: 'board_1' },
      getBoard: { boardId: 'board_1', updatedAt: 100, data: null } as FixtureBoard,
    };
    queryResults = linked;
    const view = render(<HookProbe />);

    await act(async () => {
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
      await sleep(1000);
    });
    expect(JSON.parse(localStorage.getItem('budgetbitch:boardQueue') || '[]')).toHaveLength(1);

    // Unlink — boardId becomes null.
    await act(async () => {
      queryResults = {
        getMyProfile: { shareCode: 'ABCD1234', displayName: null, linkedBoardId: null },
        getBoard: null,
      };
      view.rerender(<HookProbe />);
      await sleep(50);
    });

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('budgetbitch:flushQueues'));
      await sleep(50);
    });
    // Survives the unlink/reload: neither the item nor the queue is dropped.
    expect(JSON.parse(localStorage.getItem('budgetbitch:boardQueue') || '[]')).toHaveLength(1);
    expect(pushBoard).not.toHaveBeenCalled();

    // Relink — the pending queue is drained automatically.
    await act(async () => {
      queryResults = linked;
      view.rerender(<HookProbe />);
      await sleep(100);
    });
    expect(pushBoard).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem('budgetbitch:boardQueue') || '[]')).toHaveLength(0);
  });

  it('replays queued pushes on custom budgetbitch:flushQueues event', async () => {
    queryResults = {
      getMyProfile: { shareCode: 'ABCD1234', displayName: null, linkedBoardId: 'board_1' },
      getBoard: { boardId: 'board_1', updatedAt: 100, data: null } as FixtureBoard,
    };
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });

    render(<HookProbe />);
    await act(async () => {
      await sleep(50);
    });

    await act(async () => {
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
      await sleep(1000);
    });

    expect(pushBoard).not.toHaveBeenCalled();
    const queue = JSON.parse(localStorage.getItem('budgetbitch:boardQueue') || '[]');
    expect(queue).toHaveLength(1);

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await act(async () => {
      window.dispatchEvent(new Event('budgetbitch:flushQueues'));
      await sleep(50);
    });
    expect(pushBoard).toHaveBeenCalledTimes(1);
  });
});
