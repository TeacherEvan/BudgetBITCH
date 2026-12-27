import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, expect, test, vi, beforeEach } from 'vitest';
import { ConvexError } from 'convex/values';
import { useReceiptScan } from './use-receipt-scan';

// Mock the local expense store + id generator so the confirm path can be asserted.
const mockAddExpense = vi.fn().mockResolvedValue(undefined);
const mockUpdateExpense = vi.fn().mockResolvedValue(undefined);
const mockSaveOfflineDraft = vi.fn().mockResolvedValue(undefined);
const mockGetOfflineDraft = vi.fn().mockResolvedValue(undefined);
const mockGetAllOfflineDrafts = vi.fn().mockResolvedValue([]);
const mockUpdateOfflineDraft = vi.fn().mockResolvedValue(undefined);
const mockDeleteOfflineDraft = vi.fn().mockResolvedValue(undefined);
vi.mock('@/lib/db/stores/expenses-store', () => ({
  addExpense: (...args: unknown[]) => mockAddExpense(...args),
  updateExpense: (...args: unknown[]) => mockUpdateExpense(...args),
}));
vi.mock('@/lib/db/stores/receipt-drafts-store', () => ({
  saveOfflineDraft: (...args: unknown[]) => mockSaveOfflineDraft(...args),
  getOfflineDraft: (...args: unknown[]) => mockGetOfflineDraft(...args),
  getAllOfflineDrafts: (...args: unknown[]) => mockGetAllOfflineDrafts(...args),
  updateOfflineDraft: (...args: unknown[]) => mockUpdateOfflineDraft(...args),
  deleteOfflineDraft: (...args: unknown[]) => mockDeleteOfflineDraft(...args),
}));
vi.mock('@/lib/db/local-db', () => ({
  generateId: () => 'expense-1',
}));

// Mock Convex useMutation. The scrape call passes { payload } and should return
// a draft; answer/confirm pass ids and return {}. We branch on the arg shape.
const mockMutation = vi.fn().mockImplementation(async (args: unknown) => {
  if (args && typeof args === 'object' && 'clientDraftId' in (args as Record<string, unknown>)) {
    return { receiptId: 'receipt-1', alreadySynced: false };
  }
  if (args && typeof args === 'object' && 'answers' in (args as Record<string, unknown>)) {
    // Answer mutation returns the folded fields (as convex/receipts.answer does),
    // so a corrected total must be reflected by a subsequent confirm.
    const answers = (args as { answers: Record<string, string> }).answers;
    return {
      fields: {
        total: { value: Number(answers.total ?? 150) },
        merchant: { value: answers.merchant ?? 'CHECKERS' },
        category: { value: 'groceries' },
        date: { value: '2026-03-15' },
      },
      confidence: { total: 1, merchant: 1, category: 0.8, date: 1 },
      questions: [],
    };
  }
  if (args && typeof args === 'object' && 'payload' in (args as Record<string, unknown>)) {
    return {
      draftId: 'draft-123',
      fields: {
        total: { value: 150.0, conf: 0.9 },
        merchant: { value: 'CHECKERS', conf: 0.9 },
        category: { value: 'groceries', conf: 0.8 },
        date: { value: '2026-03-15', conf: 0.9 },
      },
      confidence: { total: 0.9, merchant: 0.9, category: 0.8, date: 0.9 },
      questions: [],
      lineItems: [
        { description: 'Milk 2L', amount: 29.99 },
        { description: 'Netflix subscription', amount: 199.0 },
        { description: 'Bread', amount: 15.5 },
      ],
    };
  }
  return {};
});

vi.mock('convex/react', () => ({
  useMutation: () => mockMutation,
}));

// Capture scanImage's OCR + preprocess deps so we don't need real canvas workers.
vi.mock('../lib/receipt/preprocess', () => ({
  preprocessImage: vi.fn().mockResolvedValue({ canvas: {} as HTMLCanvasElement }),
}));
vi.mock('../lib/receipt/ocr-worker', () => ({
  runOcrScan: vi.fn().mockResolvedValue({
    lines: [{ text: 'CHECKERS', conf: 90, y: 10, words: [] }],
    width: 100,
    height: 100,
    lang: 'eng',
    engine: 'tesseract.js@6',
    capturedAt: Date.now(),
  }),
  resetOcrWorker: vi.fn().mockResolvedValue(undefined),
}));

describe('useReceiptScan hook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    mockGetAllOfflineDrafts.mockResolvedValue([]);
    mockGetOfflineDraft.mockResolvedValue(undefined);
  });

  test('initializes with idle state and exposes scan function', () => {
    const { result } = renderHook(() => useReceiptScan());

    expect(result.current.isScanning).toBe(false);
    expect(result.current.progress).toBe(0);
    expect(result.current.draft).toBeNull();
    expect(typeof result.current.scanImage).toBe('function');
  });

  test('confirmDraft writes a categorized local expense and clears the draft', async () => {
    const { result } = renderHook(() => useReceiptScan());

    // Simulate a completed scan producing a draft.
    await act(async () => {
      await result.current.scanImage({} as HTMLImageElement, 'ZA');
    });

    expect(result.current.draft).not.toBeNull();

    // Confirm the draft → should create a local expense and clear the draft.
    await act(async () => {
      await result.current.confirmDraft();
    });

    expect(mockAddExpense).toHaveBeenCalledTimes(1);
    const entry = mockAddExpense.mock.calls[0][0];
    expect(entry.amount).toBe(150);
    expect(entry.merchant).toBe('CHECKERS');
    expect(entry.category).toBe('food'); // inferred from merchant, NOT the invalid 'groceries'
    expect(entry.source).toBe('receipt');
    expect(entry.date).toBe('2026-03-15');
    expect(result.current.draft).toBeNull();
  });

  test('confirmDraft persists itemized line items mapped to ExpenseCategory', async () => {
    const { result } = renderHook(() => useReceiptScan());

    await act(async () => {
      await result.current.scanImage({} as HTMLImageElement, 'ZA');
    });
    expect(result.current.draft?.lineItems).toHaveLength(3);

    await act(async () => {
      await result.current.confirmDraft();
    });

    const entry = mockAddExpense.mock.calls[0][0];
    expect(entry.lineItems).toEqual([
      { description: 'Milk 2L', amount: 29.99, category: 'food' },
      { description: 'Netflix subscription', amount: 199.0, category: 'subscriptions' },
      { description: 'Bread', amount: 15.5, category: 'food' },
    ]);
  });

  test('confirmDraft with skipLocalAdd confirms on server but writes no local expense', async () => {
    const { result } = renderHook(() => useReceiptScan());

    await act(async () => {
      await result.current.scanImage({} as HTMLImageElement, 'ZA');
    });
    expect(result.current.draft).not.toBeNull();

    // Caller (Quick Add) already persisted the expense, so pass skipLocalAdd
    // to avoid a duplicate write into the local expense store.
    await act(async () => {
      await result.current.confirmDraft({ merchant: 'CHECKERS' }, { skipLocalAdd: true });
    });

    // No local expense written, but the draft still cleared and the server
    // confirm mutation was invoked with the overrides.
    expect(mockAddExpense).not.toHaveBeenCalled();
    expect(result.current.draft).toBeNull();
    const entry = mockMutation.mock.calls[mockMutation.mock.calls.length - 1][0];
    expect(entry).toMatchObject({ overrides: { merchant: 'CHECKERS' } });
  });

  test('keeps the draft and reuses its local row when the server confirm fails (F13)', async () => {
    const { result } = renderHook(() => useReceiptScan());

    await act(async () => {
      await result.current.scanImage({} as HTMLImageElement, 'ZA');
    });

    mockMutation.mockRejectedValueOnce(new Error('network down'));
    await act(async () => {
      await result.current.confirmDraft();
    });

    expect(result.current.error).toBe('network down');
    expect(result.current.draft).not.toBeNull();
    expect(mockAddExpense).toHaveBeenCalledTimes(1);

    // Retry once the network is back: the draft clears and the SAME local row
    // is refreshed — no duplicate expense.
    await act(async () => {
      await result.current.confirmDraft();
    });

    expect(mockAddExpense).toHaveBeenCalledTimes(1);
    expect(mockUpdateExpense).toHaveBeenCalledTimes(1);
    expect(result.current.draft).toBeNull();
  });

  test('a stale confirmDraft callback still saves the latest answered total (no lost last answer)', async () => {
    const { result } = renderHook(() => useReceiptScan());

    await act(async () => {
      await result.current.scanImage({} as HTMLImageElement, 'ZA');
    });

    // Capture the callback BEFORE the answer lands — this is exactly what the
    // verification sheet holds while it awaits onAnswer and then calls onFinish.
    const staleConfirm = result.current.confirmDraft;

    await act(async () => {
      await result.current.answerQuestion({ total: '200' });
    });

    await act(async () => {
      await staleConfirm();
    });

    const entry = mockAddExpense.mock.calls[0][0];
    expect(entry.amount).toBe(200);
  });

  test('cancelDraft clears the draft without writing an expense', async () => {
    const { result } = renderHook(() => useReceiptScan());

    await act(async () => {
      await result.current.scanImage({} as HTMLImageElement, 'ZA');
    });
    expect(result.current.draft).not.toBeNull();

    await act(async () => {
      await result.current.cancelDraft();
    });

    expect(mockAddExpense).not.toHaveBeenCalled();
    expect(result.current.draft).toBeNull();
  });

  test('confirmDraft confirms an explicitly supplied server draft id even without a local draft', async () => {
    const { result } = renderHook(() => useReceiptScan());

    await act(async () => {
      await result.current.confirmDraft(undefined, {
        skipLocalAdd: true,
        draftId: 'tier1-draft-123',
      });
    });

    expect(mockAddExpense).not.toHaveBeenCalled();
    expect(mockMutation).toHaveBeenCalledWith(
      expect.objectContaining({ draftId: 'tier1-draft-123' }),
    );
  });

  test('replays locally queued drafts after reconnecting and removes synced drafts', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const { result } = renderHook(() => useReceiptScan());

    await act(async () => {
      await result.current.scanImage({} as HTMLImageElement, 'ZA');
    });

    expect(mockSaveOfflineDraft).toHaveBeenCalledWith(expect.objectContaining({
      clientDraftId: expect.any(String),
      payload: expect.any(Object),
    }));

    const queuedDraft = mockSaveOfflineDraft.mock.calls[0][0];
    mockGetAllOfflineDrafts.mockResolvedValue([queuedDraft]);
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });

    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(() => {
      expect(mockDeleteOfflineDraft).toHaveBeenCalledWith(queuedDraft.clientDraftId);
    });
    expect(mockMutation).toHaveBeenCalledWith(expect.objectContaining({
      clientDraftId: queuedDraft.clientDraftId,
      payload: queuedDraft.payload,
    }));
  });

  test('keeps a queued draft when server synchronization fails', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const { result } = renderHook(() => useReceiptScan());

    await act(async () => {
      await result.current.scanImage({} as HTMLImageElement, 'ZA');
    });

    const queuedDraft = mockSaveOfflineDraft.mock.calls[0][0];
    mockGetAllOfflineDrafts.mockResolvedValue([queuedDraft]);
    mockMutation.mockRejectedValueOnce(new Error('network unavailable'));
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });

    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(() => expect(mockMutation).toHaveBeenCalled());
    expect(mockDeleteOfflineDraft).not.toHaveBeenCalledWith(queuedDraft.clientDraftId);
  });

  test('online answerQuestion rethrows ConvexError and records error message', async () => {
    const { result } = renderHook(() => useReceiptScan());

    await act(async () => {
      await result.current.scanImage({} as HTMLImageElement, 'ZA');
    });

    mockMutation.mockRejectedValueOnce(new ConvexError('Invalid date for answer: 1/8/2026'));

    await act(async () => {
      await expect(result.current.answerQuestion({ date: '1/8/2026' })).rejects.toThrow(
        /Invalid date for answer: 1\/8\/2026/,
      );
    });

    expect(result.current.error).toBe('Invalid date for answer: 1/8/2026');
  });

  test('offline answerQuestion validates and normalizes date answers before queueing', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const { result } = renderHook(() => useReceiptScan());

    await act(async () => {
      await result.current.scanImage({} as HTMLImageElement, 'ZA');
    });

    const queuedDraft = mockSaveOfflineDraft.mock.calls[0][0];
    mockGetOfflineDraft.mockResolvedValue(queuedDraft);

    for (const badDate of ['99/99/9999', 'not-a-date', '1/8/2026', '2099-01-01']) {
      await act(async () => {
        await expect(result.current.answerQuestion({ date: badDate })).rejects.toThrow(
          /Invalid date for answer:/,
        );
      });
      expect(result.current.error).toContain('Invalid date for answer:');
    }
    expect(mockUpdateOfflineDraft).not.toHaveBeenCalled();

    // Blank date is omitted without throwing or queueing an empty date key.
    await act(async () => {
      await result.current.answerQuestion({ date: '   ' });
    });
    expect(mockUpdateOfflineDraft).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.answerQuestion({ date: '01/08/2026', currency: 'ZAR' });
    });
    expect(mockUpdateOfflineDraft).toHaveBeenLastCalledWith(queuedDraft.clientDraftId, {
      answers: { date: '2026-08-01', currency: 'ZAR' },
    });

    await act(async () => {
      await result.current.answerQuestion({ date: '01/08/2026', currency: 'USD' });
    });
    expect(mockUpdateOfflineDraft).toHaveBeenLastCalledWith(queuedDraft.clientDraftId, {
      answers: { date: '2026-01-08', currency: 'USD' },
    });

    await act(async () => {
      await result.current.answerQuestion({ date: '01-Aug-2026' });
    });
    expect(mockUpdateOfflineDraft).toHaveBeenLastCalledWith(queuedDraft.clientDraftId, {
      answers: { date: '2026-08-01' },
    });
  });

  test('flushOfflineDrafts strips invalid date on non-retryable ConvexError, retries once, and flushes remaining drafts', async () => {
    const draftA = {
      clientDraftId: 'draft-bad-date',
      payload: { lines: [{ text: 'CHECKERS 10.00', conf: 90, y: 10, words: [] }] },
      result: {},
      answers: { date: '99/99/9999', merchant: 'CHECKERS' },
      createdAt: Date.now(),
    };
    const draftB = {
      clientDraftId: 'draft-healthy',
      payload: { lines: [{ text: 'WOOLWORTHS 20.00', conf: 90, y: 10, words: [] }] },
      result: {},
      answers: { merchant: 'WOOLWORTHS' },
      createdAt: Date.now(),
    };

    mockGetAllOfflineDrafts.mockResolvedValue([draftA, draftB]);
    mockMutation.mockImplementation(async (args: unknown) => {
      const a = args as { clientDraftId?: string; answers?: Record<string, string> };
      if (a.clientDraftId === 'draft-bad-date' && a.answers?.date === '99/99/9999') {
        throw new ConvexError('Invalid date for answer: 99/99/9999');
      }
      return { receiptId: 'receipt-ok', alreadySynced: false };
    });

    renderHook(() => useReceiptScan());

    await waitFor(() => {
      expect(mockDeleteOfflineDraft).toHaveBeenCalledWith('draft-bad-date');
      expect(mockDeleteOfflineDraft).toHaveBeenCalledWith('draft-healthy');
    });

    expect(mockUpdateOfflineDraft).toHaveBeenCalledWith('draft-bad-date', {
      answers: { merchant: 'CHECKERS' },
    });
    expect(mockMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        clientDraftId: 'draft-bad-date',
        answers: { merchant: 'CHECKERS' },
      }),
    );
  });

  test('flushOfflineDrafts drops answers when invalid date is sole key, preserves answers on auth error, and continues after retry failure', async () => {
    const soleBadDate = {
      clientDraftId: 'draft-sole-bad-date',
      payload: { lines: [{ text: 'SHOP 10.00', conf: 90, y: 10, words: [] }] },
      result: {},
      answers: { date: 'bad' },
      createdAt: Date.now(),
    };
    const authFailDraft = {
      clientDraftId: 'draft-auth-fail',
      payload: { lines: [{ text: 'SHOP 12.00', conf: 90, y: 10, words: [] }] },
      result: {},
      answers: { date: '2026-08-01' },
      createdAt: Date.now(),
    };
    const retryFailDraft = {
      clientDraftId: 'draft-retry-fail',
      payload: { lines: [{ text: 'SHOP 15.00', conf: 90, y: 10, words: [] }] },
      result: {},
      answers: { date: 'bad' },
      createdAt: Date.now(),
    };
    const okDraft = {
      clientDraftId: 'draft-ok-after',
      payload: { lines: [{ text: 'SHOP 20.00', conf: 90, y: 10, words: [] }] },
      result: {},
      createdAt: Date.now(),
    };

    mockGetAllOfflineDrafts.mockResolvedValue([soleBadDate, authFailDraft, retryFailDraft, okDraft]);
    mockMutation.mockImplementation(async (args: unknown) => {
      const a = args as { clientDraftId?: string; answers?: Record<string, string> };
      if (a.clientDraftId === 'draft-sole-bad-date' && a.answers?.date === 'bad') {
        throw new ConvexError('Invalid date for answer: bad');
      }
      if (a.clientDraftId === 'draft-auth-fail') {
        throw new ConvexError('Authentication required');
      }
      if (a.clientDraftId === 'draft-retry-fail') {
        if (a.answers?.date === 'bad') {
          throw new ConvexError('Invalid date for answer: bad');
        }
        throw new Error('temporary network glitch');
      }
      return { receiptId: 'receipt-ok', alreadySynced: false };
    });

    renderHook(() => useReceiptScan());

    await waitFor(() => {
      expect(mockDeleteOfflineDraft).toHaveBeenCalledWith('draft-sole-bad-date');
      expect(mockDeleteOfflineDraft).toHaveBeenCalledWith('draft-ok-after');
    });

    expect(mockUpdateOfflineDraft).toHaveBeenCalledWith('draft-sole-bad-date', {
      answers: undefined,
    });
    const soleRetryCall = mockMutation.mock.calls.find(
      ([arg]) =>
        (arg as { clientDraftId?: string }).clientDraftId === 'draft-sole-bad-date' &&
        !('answers' in (arg as Record<string, unknown>)),
    );
    expect(soleRetryCall).toBeTruthy();

    expect(mockUpdateOfflineDraft).not.toHaveBeenCalledWith(
      'draft-auth-fail',
      expect.anything(),
    );
    expect(mockDeleteOfflineDraft).not.toHaveBeenCalledWith('draft-auth-fail');
    expect(mockDeleteOfflineDraft).not.toHaveBeenCalledWith('draft-retry-fail');
    expect(mockUpdateOfflineDraft).toHaveBeenCalledWith('draft-retry-fail', {
      answers: undefined,
    });
  });
});
