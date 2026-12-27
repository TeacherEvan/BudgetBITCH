// hooks/use-account-sync.test.tsx
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, waitFor, cleanup } from '@testing-library/react';
import { BOARD_CHANGED_EVENT } from '@/lib/types/budget';
import {
  clearAllData,
  addExpense,
  getExpenses,
  recordLocalWrite,
} from '@/lib/db/local-db';
import {
  setCurrentAccountId,
  saveLocalAccount,
} from '@/lib/db/accountStorage';
import type { ExpenseEntry } from '@/lib/types/budget';

let queryResults: Record<string, unknown> = {};
const pushBoard = vi.fn(async () => ({ success: true, applied: true }));

vi.mock('@convex-dev/auth/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
}));

// Guards regression: double vi.mock factory for 'convex/react' (fixed in the
// Budget Boss god-module decomposition, 2026-08-18). A previous revision
// declared two factories for the same module — only one wins non-deterministically,
// so listMyAccounts intermittently resolved to null, dropping every auto-push.
// Fixed by keeping exactly one factory below.
//
// Guards regression: module-level isFlushingBoard singleton (fixed in the same
// commit). A previous isFlushingBoard declared at module scope survived across
// tests in the same Vitest worker — a test that left it true poisoned every
// subsequent test. Fixed by moving it into a useRef inside the hook so it resets
// on unmount. listMyAccounts takes no args ({}); getAccountBoard takes { boardId }.
// Instrument the serialization step so a board switch can land mid-await,
// which is the exact window where a stale boardId used to be pushed.
const serializeGate = vi.hoisted(() => ({
  armed: false,
  started: false,
  release: null as (() => void) | null,
}));

const applyGate = vi.hoisted(() => ({
  armed: false,
  started: false,
  release: null as (() => void) | null,
  reject: null as ((err: Error) => void) | null,
}));

vi.mock('@/lib/db/local-db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db/local-db')>();
  return {
    ...actual,
    serializeBoardForSync: async () => {
      if (serializeGate.armed) {
        serializeGate.armed = false;
        serializeGate.started = true;
        await new Promise<void>((resolve) => {
          serializeGate.release = resolve;
        });
      }
      return actual.serializeBoardForSync();
    },
    applyRemoteBoard: async (
      map: Parameters<typeof actual.applyRemoteBoard>[0],
    ) => {
      if (applyGate.armed) {
        applyGate.armed = false;
        applyGate.started = true;
        await new Promise<void>((resolve, reject) => {
          applyGate.release = resolve;
          applyGate.reject = reject;
        });
      }
      return actual.applyRemoteBoard(map);
    },
  };
});

const myAccountsResult: unknown[] = [];
vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useConvex: () => ({
    query: async () => null,
  }),
  useMutation: () => pushBoard,
  useQuery: (_ref: { __name__?: string } | string, args: unknown) => {
    if (args === 'skip') return undefined;
    if (args && typeof args === 'object' && Object.keys(args).length === 0) {
      return myAccountsResult;
    }
    const boardId =
      args && typeof args === 'object' && 'boardId' in args
        ? String((args as { boardId?: unknown }).boardId ?? '')
        : '';
    const byBoard = queryResults.boardsById as Record<string, unknown> | undefined;
    if (byBoard && boardId in byBoard) {
      return byBoard[boardId] ?? null;
    }
    return queryResults.getBoard ?? null;
  },
}));

import { useAccountSync } from './use-account-sync';

function HookProbe() {
  const { boardId, loading, lastError } = useAccountSync();
  // Expose resolution state so tests can waitFor boardId to settle BEFORE
  // dispatching an edit. Dispatching while boardId is still null schedules a
  // push that the boardId-change reset effect then cancels (real race that
  // made these tests flaky on CI).
  return (
    <div
      data-testid="probe"
      data-board-id={boardId ?? ''}
      data-loading={loading ? '1' : '0'}
      data-last-error={lastError ?? ''}
    />
  );
}

function ProbeWithSyncNow() {
  const { syncNow, boardId, loading } = useAccountSync();
  return (
    <div
      data-testid="probe"
      data-board-id={boardId ?? ''}
      data-loading={loading ? '1' : '0'}
    >
      <button data-testid="sync" onClick={() => void syncNow()}>sync</button>
    </div>
  );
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
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Wait until HookProbe reports the active board has resolved to `expected`
// (loading complete). Dispatching an edit before boardId settles schedules a
// push that the boardId-change reset effect immediately cancels — the real
// race behind the CI flakes. Polling for the resolved value is deterministic
// regardless of runner speed.
async function waitForBoard(
  result: { getByTestId: (id: string) => HTMLElement },
  expected: string,
): Promise<void> {
  await waitFor(() => {
    const el = result.getByTestId('probe');
    expect(el.getAttribute('data-loading')).toBe('0');
    expect(el.getAttribute('data-board-id')).toBe(expected);
  });
}

beforeEach(async () => {
  cleanup();
  queryResults = { getBoard: null };
  myAccountsResult.length = 0;
  pushBoard.mockClear();
  serializeGate.armed = false;
  serializeGate.started = false;
  serializeGate.release = null;
  applyGate.armed = false;
  applyGate.started = false;
  applyGate.release = null;
  applyGate.reject = null;
  await clearAllData();
  localStorage.clear();
  // Seed the active account as a shared account with a boardId.
  await setCurrentAccountId('acc-family');
  await saveLocalAccount({
    accountId: 'acc-family',
    umbrella: 'family',
    name: 'Family',
    boardId: 'board_family',
    inviteCode: 'ABCDEF12',
    role: 'owner',
    hasLocalData: true,
  });
});

afterEach(() => {
  cleanup();
});

describe('useAccountSync', () => {
  it('pulls a newer remote account board into local storage', async () => {
    const localExp = makeExpense('exp-1', 100);
    await addExpense(localExp);
    const expenses = await getExpenses();
    expect(expenses.find(e => e.id === 'exp-1')?.amount).toBe(100);

    const result = render(<HookProbe />);

    await act(async () => {
      queryResults = {
        getBoard: {
          boardId: 'board_family',
          updatedAt: Date.now() + 5_000_000,
          data: {
            'expenses:exp-1': {
              value: { ...makeExpense('exp-1', 999) },
              updatedAt: Date.now() + 5_000_000,
            },
          },
        } as FixtureBoard,
      };
      result.rerender(<HookProbe />);
      await sleep(50);
    });

    await waitFor(async () => {
      const local = await getExpenses();
      expect(local.find(e => e.id === 'exp-1')?.amount).toBe(999);
    });
  });

  it('does not clobber a local edit when the remote board is older (lossless pull)', async () => {
    const localExp = makeExpense('exp-1', 100);
    await addExpense(localExp);
    await recordLocalWrite('expenses', 'exp-1');

    const result = render(<HookProbe />);

    // Remote board is OLDER than the local write (updatedAt well in the past).
    await act(async () => {
      queryResults = {
        getBoard: {
          boardId: 'board_family',
          updatedAt: 100, // older than the local write (Date.now())
          data: {
            'expenses:exp-1': {
              value: { ...makeExpense('exp-1', 999) },
              updatedAt: 100,
            },
          },
        } as FixtureBoard,
      };
      result.rerender(<HookProbe />);
      await sleep(50);
    });

    // Local edit must survive the stale pull.
    await waitFor(async () => {
      const local = await getExpenses();
      expect(local.find(e => e.id === 'exp-1')?.amount).toBe(100);
    });
  });

  it('debounces rapid local edits into a single push to the account board', async () => {
    const result = render(<HookProbe />);
    // Wait for the active account's boardId to resolve + push listener attach.
    await waitForBoard(result, 'board_family');
    await act(async () => {
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
    });

    // Poll past the 800ms debounce instead of a fixed sleep (CI-flake fix).
    await waitFor(() => expect(pushBoard).toHaveBeenCalledTimes(1), {
      timeout: 6000,
    });
    const firstCall = (pushBoard.mock.calls[0] as unknown[])[0] as {
      boardId: string;
    };
    expect(firstCall.boardId).toBe('board_family');
  });

  it('pushes to personal board when active account is personal', async () => {
    await setCurrentAccountId('personal');
    const result = render(<HookProbe />);
    await waitForBoard(result, 'personal');
    await act(async () => {
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
    });
    await waitFor(() => expect(pushBoard).toHaveBeenCalledTimes(1), {
      timeout: 3000,
    });
    const firstCall = (pushBoard.mock.calls[0] as unknown[])[0] as { boardId: string };
    expect(firstCall.boardId).toBe('personal');
  });

  it('queues an offline edit to localStorage instead of pushing', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const result = render(<HookProbe />);

    // Wait for the active account's boardId to resolve before editing.
    await waitForBoard(result, 'board_family');

    await act(async () => {
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
    });

    // Offline: the edit must queue, never push. Poll the queue instead of a
    // fixed sleep so we assert on the settled state, not a timing guess.
    await waitFor(() => {
      const queue = JSON.parse(localStorage.getItem('budgetbitch:accountBoardQueue') || '[]');
      expect(queue).toHaveLength(1);
    }, { timeout: 3000 });
    expect(pushBoard).not.toHaveBeenCalled();

    await act(async () => {
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(pushBoard).toHaveBeenCalledTimes(1), {
      timeout: 3000,
    });
  });

  it('replays queued pushes on custom budgetbitch:flushQueues event', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const result = render(<HookProbe />);

    // Wait for the active account's boardId to resolve before editing.
    await waitForBoard(result, 'board_family');

    await act(async () => {
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
    });

    await waitFor(() => {
      const queue = JSON.parse(localStorage.getItem('budgetbitch:accountBoardQueue') || '[]');
      expect(queue).toHaveLength(1);
    }, { timeout: 3000 });
    expect(pushBoard).not.toHaveBeenCalled();

    await act(async () => {
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
      window.dispatchEvent(new Event('budgetbitch:flushQueues'));
    });
    await waitFor(() => expect(pushBoard).toHaveBeenCalledTimes(1), {
      timeout: 3000,
    });
  });

  it('re-resolves boardId and triggers push/pull on active account switch event', async () => {
    const result = render(<HookProbe />);
    // Wait for initial load to resolve (family board).
    await waitForBoard(result, 'board_family');

    // Switch account to one with board_another
    await act(async () => {
      await saveLocalAccount({
        accountId: 'another_account',
        umbrella: 'family',
        name: 'Another Family',
        boardId: 'board_another',
        inviteCode: null,
        role: 'owner',
        hasLocalData: true,
      });
      await setCurrentAccountId('another_account');
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT, { detail: { source: 'switch' } }));
    });

    // Wait for the switch to re-resolve boardId before editing.
    await waitForBoard(result, 'board_another');

    // Verify it schedules a push under the new boardId on subsequent board edits
    await act(async () => {
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
    });

    await waitFor(() => expect(pushBoard).toHaveBeenCalledTimes(1), {
      timeout: 3000,
    });
    const lastCall = (pushBoard.mock.calls[0] as unknown[])[0] as { boardId: string };
    expect(lastCall.boardId).toBe('board_another');
  });

  it('syncNow forces an immediate push of the active account board', async () => {
    const result = render(<ProbeWithSyncNow />);
    // Wait for the active account's boardId to resolve before clicking.
    await waitForBoard(result, 'board_family');
    pushBoard.mockClear();

    await act(async () => {
      result.getByTestId('sync').click();
    });

    await waitFor(() => expect(pushBoard).toHaveBeenCalledTimes(1), {
      timeout: 3000,
    });
    const call = (pushBoard.mock.calls[0] as unknown[])[0] as { boardId: string };
    expect(call.boardId).toBe('board_family');
  });

  it('syncNow pushes to the personal board (personal has no boardId but is pushable)', async () => {
    await setCurrentAccountId('personal');
    const result = render(<ProbeWithSyncNow />);
    await waitForBoard(result, 'personal');
    pushBoard.mockClear();

    await act(async () => {
      result.getByTestId('sync').click();
    });

    await waitFor(() => expect(pushBoard).toHaveBeenCalledTimes(1), {
      timeout: 3000,
    });
    const call = (pushBoard.mock.calls[0] as unknown[])[0] as { boardId: string };
    expect(call.boardId).toBe('personal');
  });

  it('auto-pushes a shared account even when localAccounts is empty (dashboard case)', async () => {
    // Active account is a shared account, but localAccounts has NO entry for it
    // — this is the exact dashboard scenario where the bug dropped every push.
    await setCurrentAccountId('acc-family');
    // Explicitly leave the local accounts cache empty.
    await clearAllData();
    await setCurrentAccountId('acc-family');
    myAccountsResult.length = 0;
    myAccountsResult.push({
      accountId: 'acc-family',
      boardId: 'board_family',
      umbrella: 'family',
      name: 'Family',
      role: 'owner',
    });

    const result = render(<HookProbe />);
    // resolveActiveBoard hits the listMyAccounts fallback (local cache cleared);
    // wait for boardId to actually resolve before dispatching, so the edit
    // isn't cancelled by the boardId reset effect (deterministic on CI).
    await waitForBoard(result, 'board_family');

    await act(async () => {
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
    });

    // The edit listener debounces the push by PUSH_DEBOUNCE_MS (800ms) before
    // the async doPush chain runs. Poll until the push lands instead of a fixed
    // sleep so the assertion is deterministic regardless of runner speed.
    await waitFor(() => expect(pushBoard).toHaveBeenCalledTimes(1), {
      timeout: 3000,
    });
    const call = (pushBoard.mock.calls[0] as unknown[])[0] as { boardId: string };
    expect(call.boardId).toBe('board_family');
  });

  it('guards regression: does not push board A data when a switch lands mid-serialization', async () => {
    const result = render(<HookProbe />);
    await waitForBoard(result, 'board_family');
    pushBoard.mockClear();
    serializeGate.armed = true;

    await act(async () => {
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT));
    });
    await waitFor(() => expect(serializeGate.started).toBe(true), { timeout: 4000 });

    // A switch resolves a different boardId while the first board's snapshot
    // is still being serialized.
    await act(async () => {
      await saveLocalAccount({
        accountId: 'another_account',
        umbrella: 'family',
        name: 'Another Family',
        boardId: 'board_another',
        inviteCode: null,
        role: 'owner',
        hasLocalData: true,
      });
      await setCurrentAccountId('another_account');
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT, { detail: { source: 'switch' } }));
    });
    await waitForBoard(result, 'board_another');

    await act(async () => {
      serializeGate.release?.();
    });
    await sleep(50);

    expect(pushBoard).not.toHaveBeenCalledWith(
      expect.objectContaining({ boardId: 'board_family' }),
    );
  });

  it('guards regression (F12b): switch while applyRemoteBoard is in flight applies the new board and does not poison lastAppliedAt', async () => {
    const boardATs = 5_000_000;
    const boardBTs1 = 1_000_000;
    const boardBTs2 = 2_000_000;

    queryResults = {
      boardsById: {
        board_family: {
          boardId: 'board_family',
          updatedAt: boardATs,
          data: {
            'expenses:exp-a': {
              value: { ...makeExpense('exp-a', 111) },
              updatedAt: boardATs,
            },
          },
        } as FixtureBoard,
        board_another: {
          boardId: 'board_another',
          updatedAt: boardBTs1,
          data: {
            'expenses:exp-b': {
              value: { ...makeExpense('exp-b', 777) },
              updatedAt: boardBTs1,
            },
          },
        } as FixtureBoard,
      },
    };

    applyGate.armed = true;
    const result = render(<HookProbe />);
    await waitFor(() => expect(applyGate.started).toBe(true), { timeout: 4000 });

    // Switch to board_another while board_family's applyRemoteBoard is still paused.
    await act(async () => {
      await saveLocalAccount({
        accountId: 'another_account',
        umbrella: 'family',
        name: 'Another Family',
        boardId: 'board_another',
        inviteCode: null,
        role: 'owner',
        hasLocalData: true,
      });
      await setCurrentAccountId('another_account');
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT, { detail: { source: 'switch' } }));
    });
    await waitForBoard(result, 'board_another');

    // Release board_family's paused apply — it must NOT overwrite board_another's lastAppliedAt.
    await act(async () => {
      applyGate.release?.();
    });

    await waitFor(async () => {
      const local = await getExpenses();
      expect(local.find((e) => e.id === 'exp-b')?.amount).toBe(777);
    }, { timeout: 4000 });

    // A follow-up board_another update still BELOW boardATs (2M < 5M) must apply.
    await act(async () => {
      queryResults = {
        boardsById: {
          ...(queryResults.boardsById as Record<string, unknown>),
          board_another: {
            boardId: 'board_another',
            updatedAt: boardBTs2,
            data: {
              'expenses:exp-b': {
                value: { ...makeExpense('exp-b', 888) },
                updatedAt: boardBTs2,
              },
            },
          } as FixtureBoard,
        },
      };
      result.rerender(<HookProbe />);
    });

    await waitFor(async () => {
      const local = await getExpenses();
      expect(local.find((e) => e.id === 'exp-b')?.amount).toBe(888);
    }, { timeout: 4000 });
  });

  it('guards regression: failing applyRemoteBoard for an old board does not strand a switched board or leak lastError', async () => {
    const boardATs = 5_000_000;
    const boardBTs = 2_000_000;

    queryResults = {
      boardsById: {
        board_family: {
          boardId: 'board_family',
          updatedAt: boardATs,
          data: {
            'expenses:exp-a': {
              value: { ...makeExpense('exp-a', 111) },
              updatedAt: boardATs,
            },
          },
        } as FixtureBoard,
        board_another: {
          boardId: 'board_another',
          updatedAt: boardBTs,
          data: {
            'expenses:exp-b': {
              value: { ...makeExpense('exp-b', 777) },
              updatedAt: boardBTs,
            },
          },
        } as FixtureBoard,
      },
    };

    applyGate.armed = true;
    const result = render(<HookProbe />);
    await waitFor(() => expect(applyGate.started).toBe(true), { timeout: 4000 });

    await act(async () => {
      await saveLocalAccount({
        accountId: 'another_account',
        umbrella: 'family',
        name: 'Another Family',
        boardId: 'board_another',
        inviteCode: null,
        role: 'owner',
        hasLocalData: true,
      });
      await setCurrentAccountId('another_account');
      window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT, { detail: { source: 'switch' } }));
    });
    await waitForBoard(result, 'board_another');

    await act(async () => {
      applyGate.reject?.(new Error('Old board IDB failure'));
    });

    await waitFor(async () => {
      const local = await getExpenses();
      expect(local.find((e) => e.id === 'exp-b')?.amount).toBe(777);
    }, { timeout: 4000 });
    expect(result.getByTestId('probe').getAttribute('data-last-error')).toBe('');
  });

  it('sets lastError when applyRemoteBoard fails for the currently active board', async () => {
    queryResults = {
      boardsById: {
        board_family: {
          boardId: 'board_family',
          updatedAt: 5_000_000,
          data: {
            'expenses:exp-a': {
              value: { ...makeExpense('exp-a', 111) },
              updatedAt: 5_000_000,
            },
          },
        } as FixtureBoard,
      },
    };

    applyGate.armed = true;
    const result = render(<HookProbe />);
    await waitFor(() => expect(applyGate.started).toBe(true), { timeout: 4000 });

    await act(async () => {
      applyGate.reject?.(new Error('Active board IDB failure'));
    });

    await waitFor(() => {
      expect(result.getByTestId('probe').getAttribute('data-last-error')).toBe(
        'Active board IDB failure',
      );
    }, { timeout: 4000 });
  });
});
