import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { setActiveGuard } from '@/components/shared-board/shared-delete-guard-provider';

// Capture the callbacks so tests can drive confirm/delete, audio, and haptics.
const refs = vi.hoisted(() => ({
  confirm: { __fn: 'confirm' },
  deleteReceipt: { __fn: 'deleteReceipt' },
  listReceipts: { __fn: 'listReceipts' },
}));

const hoisted = vi.hoisted(() => ({
  confirmFn: vi.fn(async () => ({ success: true })),
  deleteFn: vi.fn(async () => ({ success: true })),
  addExpense: vi.fn(async () => {}),
  addExpensesBulk: vi.fn(async () => {}),
  updateExpense: vi.fn(async () => {}),
  deleteExpense: vi.fn(async () => {}),
  boardCurrency: null as string | null,
  generateIdSeq: 0,
  queryResult: undefined as unknown,
  hapticTrigger: vi.fn(),
  playPaperTearSound: vi.fn(),
  playSuccessChime: vi.fn(),
}));

vi.mock('../../../convex/_generated/api', () => ({
  api: {
    receipts: {
      confirm: refs.confirm,
      deleteReceipt: refs.deleteReceipt,
      listReceipts: refs.listReceipts,
    },
  },
}));

vi.mock('convex/react', () => ({
  useQuery: () => hoisted.queryResult,
  useMutation: (mutation: unknown) => {
    if (mutation === refs.deleteReceipt) {
      return hoisted.deleteFn;
    }
    return hoisted.confirmFn;
  },
}));

vi.mock('@/hooks/use-haptic', () => ({
  useHaptic: () => ({
    trigger: hoisted.hapticTrigger,
  }),
}));

vi.mock('@/lib/audio/sound-fx', () => ({
  playPaperTearSound: hoisted.playPaperTearSound,
  playSuccessChime: hoisted.playSuccessChime,
}));

vi.mock('@/lib/db/stores/expenses-store', () => ({
  addExpense: hoisted.addExpense,
  addExpensesBulk: hoisted.addExpensesBulk,
  updateExpense: hoisted.updateExpense,
  deleteExpense: hoisted.deleteExpense,
}));

vi.mock('@/lib/db/local-db', () => ({
  generateId: () => `test-expense-id-${++hoisted.generateIdSeq}`,
}));

vi.mock('@/hooks/use-currency', () => ({
  useResolvedCurrency: () => hoisted.boardCurrency,
}));

import { ReceiptDraftsList } from './receipt-drafts-list';

const {
  confirmFn,
  deleteFn,
  addExpense,
  addExpensesBulk,
  updateExpense,
  deleteExpense,
  hapticTrigger,
  playPaperTearSound,
  playSuccessChime,
} = hoisted;

const draft = {
  _id: 'receipt-1',
  _creationTime: 1_700_000_000_000,
  userId: 'u1',
  amount: 30,
  merchant: 'LINE Shop',
  category: 'food',
  date: '2026-07-21',
  source: 'line',
  status: 'draft',
  engine: 'scraper-bot',
  geminiModel: 'scraper-bot',
  imageMimeType: 'application/json',
  imageSizeBytes: 0,
  parsedAt: 1_700_000_000_000,
  items: [
    { title: 'Pad Thai', type: 'food', amount: 20 },
    { title: 'Iced Tea', type: 'food', amount: 10 },
  ],
};

beforeEach(() => {
  hoisted.confirmFn.mockClear();
  hoisted.deleteFn.mockClear();
  hoisted.addExpense.mockClear();
  hoisted.addExpensesBulk.mockClear();
  hoisted.updateExpense.mockClear();
  hoisted.deleteExpense.mockClear();
  hoisted.boardCurrency = null;
  hoisted.generateIdSeq = 0;
  hoisted.hapticTrigger.mockClear();
  hoisted.playPaperTearSound.mockClear();
  hoisted.playSuccessChime.mockClear();
  hoisted.queryResult = undefined;
  localStorage.clear();
  setActiveGuard(null);
});

afterEach(() => {
  setActiveGuard(null);
  localStorage.clear();
});

describe('ReceiptDraftsList', () => {
  it('renders nothing when there are no bot drafts', () => {
    hoisted.queryResult = { receipts: [], nextCursor: null };
    const { container } = render(<ReceiptDraftsList />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders bot drafts list and shows reconciliation badge', () => {
    hoisted.queryResult = { receipts: [draft], nextCursor: null };
    render(<ReceiptDraftsList />);

    expect(screen.getByText('Receipts to review')).toBeInTheDocument();
    expect(screen.getByDisplayValue('30')).toBeInTheDocument();
    expect(screen.getByDisplayValue('LINE Shop')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Pad Thai')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Iced Tea')).toBeInTheDocument();

    // Check reconciliation badge: 20 + 10 = 30, matches total
    expect(screen.getByTestId('line-items-reconciliation-badge-receipt-1')).toHaveTextContent(
      'Reconciled (30.00)'
    );
  });

  it('allows field editing overrides (amount, merchant, category, date)', async () => {
    hoisted.queryResult = { receipts: [draft], nextCursor: null };
    render(<ReceiptDraftsList />);

    const amountInput = screen.getByLabelText('Amount') as HTMLInputElement;
    const merchantInput = screen.getByLabelText('Merchant') as HTMLInputElement;
    const categorySelect = screen.getByLabelText('Category') as HTMLSelectElement;
    const dateInput = screen.getByLabelText('Date') as HTMLInputElement;

    fireEvent.change(amountInput, { target: { value: '45.00' } });
    fireEvent.change(merchantInput, { target: { value: 'Night Market Stall' } });
    fireEvent.change(categorySelect, { target: { value: 'entertainment' } });
    fireEvent.change(dateInput, { target: { value: '2026-08-01' } });

    // Since items are present (20 + 10 = 30), now items sum 30 != amount 45 -> displays discrepancy badge
    expect(screen.getByTestId('line-items-reconciliation-badge-receipt-1')).toHaveTextContent(
      'Items 30.00 / 45.00'
    );

    fireEvent.click(screen.getByText('Save expense'));

    await waitFor(() => {
      expect(confirmFn).toHaveBeenCalledWith({
        draftId: 'receipt-1',
        overrides: expect.objectContaining({
          amount: 45,
          merchant: 'Night Market Stall',
          category: 'entertainment',
          date: '2026-08-01',
        }),
      });
    });
  });

  // Regression for P2-N10: Number(e.target.value) on a controlled number input
  // collapsed "12.50" to 12.5 while typing, making cents impossible to enter.
  it('keeps decimal line-item amounts as text while editing and parses them on save', async () => {
    hoisted.queryResult = { receipts: [draft], nextCursor: null };
    render(<ReceiptDraftsList />);

    const item1Amount = screen.getByLabelText('Item 1 amount') as HTMLInputElement;
    expect(item1Amount).toHaveValue(20);

    fireEvent.change(item1Amount, { target: { value: '12.50' } });
    expect(item1Amount.value).toBe('12.50');

    fireEvent.click(screen.getByText('Save expense'));

    await waitFor(() => {
      expect(confirmFn).toHaveBeenCalledWith(
        expect.objectContaining({
          overrides: expect.objectContaining({
            items: expect.arrayContaining([
              expect.objectContaining({ title: 'Pad Thai', amount: 12.5 }),
            ]),
          }),
        })
      );
      expect(addExpensesBulk).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ merchant: 'Pad Thai', amount: 12.5 }),
        ])
      );
    });
  });

  it('supports adding and deleting line items with tactile feedback', async () => {
    hoisted.queryResult = { receipts: [draft], nextCursor: null };
    render(<ReceiptDraftsList />);

    // Initially 2 items
    expect(screen.getByDisplayValue('Pad Thai')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Iced Tea')).toBeInTheDocument();

    // Click "Add line item"
    const addBtn = screen.getByTestId('add-item-btn-receipt-1');
    fireEvent.click(addBtn);

    expect(hapticTrigger).toHaveBeenCalledWith('light');
    expect(playPaperTearSound).toHaveBeenCalledTimes(1);

    // An item 3 is added
    expect(screen.getByText('Item 3')).toBeInTheDocument();
    const item3Title = screen.getByLabelText('Item 3 title');
    fireEvent.change(item3Title, { target: { value: 'Mango Sticky Rice' } });
    const item3Amount = screen.getByLabelText('Item 3 amount');
    fireEvent.change(item3Amount, { target: { value: '15' } });

    // Delete item 1 (Pad Thai)
    const removeBtn = screen.getByTestId('remove-item-btn-receipt-1-0');
    fireEvent.click(removeBtn);

    expect(hapticTrigger).toHaveBeenCalledWith('heavy');
    expect(playPaperTearSound).toHaveBeenCalledTimes(2);

    expect(screen.queryByDisplayValue('Pad Thai')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('Mango Sticky Rice')).toBeInTheDocument();
  });

  it('triggers haptic success and chime on handleSave with bulk expense creation', async () => {
    hoisted.queryResult = { receipts: [draft], nextCursor: null };
    render(<ReceiptDraftsList />);

    fireEvent.click(screen.getByText('Save expense'));

    await waitFor(() => {
      expect(confirmFn).toHaveBeenCalledTimes(1);
      expect(addExpensesBulk).toHaveBeenCalledWith([
        expect.objectContaining({
          amount: 20,
          merchant: 'Pad Thai',
          category: 'food',
        }),
        expect.objectContaining({
          amount: 10,
          merchant: 'Iced Tea',
          category: 'food',
        }),
      ]);
      expect(hapticTrigger).toHaveBeenCalledWith('success');
      expect(playSuccessChime).toHaveBeenCalledTimes(1);
    });
  });

  it('saves single expense fallback when receipt has no line items', async () => {
    const singleDraft = { ...draft, items: undefined, lineItems: undefined };
    hoisted.queryResult = { receipts: [singleDraft], nextCursor: null };
    render(<ReceiptDraftsList />);

    fireEvent.click(screen.getByText('Save expense'));

    await waitFor(() => {
      expect(addExpense).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 30,
          merchant: 'LINE Shop',
          category: 'food',
        })
      );
      expect(confirmFn).toHaveBeenCalledTimes(1);
      expect(hapticTrigger).toHaveBeenCalledWith('success');
      expect(playSuccessChime).toHaveBeenCalledTimes(1);
    });
  });

  it('triggers haptic warning on handleDiscard and deletes server draft', async () => {
    hoisted.queryResult = { receipts: [draft], nextCursor: null };
    render(<ReceiptDraftsList />);

    fireEvent.click(screen.getByText('Discard'));

    await waitFor(() => {
      expect(deleteFn).toHaveBeenCalledTimes(1);
      expect(deleteFn).toHaveBeenCalledWith({ receiptId: 'receipt-1' });
      expect(hapticTrigger).toHaveBeenCalledWith('warning');
      expect(addExpense).not.toHaveBeenCalled();
      expect(addExpensesBulk).not.toHaveBeenCalled();
    });
  });

  // F42: the local rows are written FIRST, so a failed server confirm can never
  // lose the receipt. The draft stays listed and the rows stay in the ledger.
  it('keeps the local expense when the server confirm fails (receipt never lost)', async () => {
    hoisted.confirmFn.mockRejectedValueOnce(new Error('Network error'));
    hoisted.queryResult = { receipts: [draft], nextCursor: null };
    render(<ReceiptDraftsList />);

    fireEvent.click(screen.getByText('Save expense'));

    await waitFor(() => {
      expect(screen.getByText('Network error')).toBeInTheDocument();
    });

    expect(addExpensesBulk).toHaveBeenCalledTimes(1);
    expect(deleteExpense).not.toHaveBeenCalled();
    expect(playSuccessChime).not.toHaveBeenCalled();
  });

  // F42 retry: a second Save for the same draft reuses the earlier row IDs via
  // updateExpense instead of deleting/recreating or duplicating them.
  it('reuses its earlier row IDs via updateExpense on retry after a failed confirm', async () => {
    hoisted.confirmFn.mockRejectedValueOnce(new Error('Network error'));
    hoisted.queryResult = { receipts: [draft], nextCursor: null };
    render(<ReceiptDraftsList />);

    fireEvent.click(screen.getByText('Save expense'));
    await waitFor(() => expect(screen.getByText('Network error')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Save expense'));
    await waitFor(() => expect(confirmFn).toHaveBeenCalledTimes(2));

    expect(deleteExpense).not.toHaveBeenCalled();
    expect(addExpensesBulk).toHaveBeenCalledTimes(1);
    expect(updateExpense).toHaveBeenCalledTimes(2);
    const updateCalls = hoisted.updateExpense.mock.calls as unknown as Array<Array<{ id: string }>>;
    expect(updateCalls.map((c) => c[0].id)).toEqual([
      'test-expense-id-1',
      'test-expense-id-2',
    ]);
  });

  // F31: the bot draft's printed currency is converted to the board currency,
  // with each line item recording its OWN printed amount.
  it('converts a foreign-currency bot draft to the board currency on save', async () => {
    hoisted.boardCurrency = 'USD';
    const euroDraft = { ...draft, currency: 'EUR' };
    hoisted.queryResult = { receipts: [euroDraft], nextCursor: null };
    render(<ReceiptDraftsList />);

    fireEvent.click(screen.getByText('Save expense'));

    await waitFor(() => expect(addExpensesBulk).toHaveBeenCalledTimes(1));
    const firstCalls = hoisted.addExpensesBulk.mock.calls as unknown as Array<Array<unknown>>;
    const rows = firstCalls[0]?.[0] as Array<Record<string, unknown>>;
    // 20 EUR -> 21.70 USD, 10 EUR -> 10.85 USD (EUR=1, USD=1.085 fallback rates)
    expect(rows[0]).toMatchObject({
      amount: 21.7,
      currency: 'USD',
      originalAmount: 20,
      originalCurrency: 'EUR',
    });
    expect(rows[1]).toMatchObject({
      amount: 10.85,
      currency: 'USD',
      originalAmount: 10,
      originalCurrency: 'EUR',
    });
    // The server draft keeps its printed values + currency.
    expect(confirmFn).toHaveBeenCalledWith(
      expect.objectContaining({
        overrides: expect.objectContaining({ amount: 30, currency: 'EUR' }),
      }),
    );
  });

  it('on a shared board, retry reuses existing IDs across remount and discard routes through requestDelete', async () => {
    const requestDelete = vi.fn(async () => {});
    setActiveGuard({
      isShared: true,
      loaded: true,
      requestDelete,
      approve: vi.fn(async () => {}),
      reject: vi.fn(async () => {}),
      pendingForMe: [],
      pendingByMe: [],
    });

    hoisted.confirmFn.mockRejectedValueOnce(new Error('Confirm down'));
    hoisted.queryResult = { receipts: [draft], nextCursor: null };
    const { unmount } = render(<ReceiptDraftsList />);

    fireEvent.click(screen.getByText('Save expense'));
    await waitFor(() => expect(screen.getByText('Confirm down')).toBeInTheDocument());
    expect(addExpensesBulk).toHaveBeenCalledTimes(1);

    // Simulate reload/remount — saved row IDs must persist and be reused.
    unmount();
    hoisted.confirmFn.mockRejectedValueOnce(new Error('Confirm still down'));
    render(<ReceiptDraftsList />);

    fireEvent.click(screen.getByText('Save expense'));
    await waitFor(() => expect(screen.getByText('Confirm still down')).toBeInTheDocument());

    expect(deleteExpense).not.toHaveBeenCalled();
    expect(requestDelete).not.toHaveBeenCalled();
    expect(addExpensesBulk).toHaveBeenCalledTimes(1);
    expect(updateExpense).toHaveBeenCalledTimes(2);
    const updateCalls = hoisted.updateExpense.mock.calls as unknown as Array<Array<{ id: string }>>;
    expect(updateCalls.map((c) => c[0].id)).toEqual([
      'test-expense-id-1',
      'test-expense-id-2',
    ]);

    // Discarding after failed confirm on a shared board must request partner approval.
    fireEvent.click(screen.getByText('Discard'));
    await waitFor(() => expect(deleteFn).toHaveBeenCalledTimes(1));
    expect(deleteExpense).not.toHaveBeenCalled();
    expect(requestDelete).toHaveBeenCalledTimes(2);
    expect(requestDelete).toHaveBeenCalledWith('expenses', 'test-expense-id-1');
    expect(requestDelete).toHaveBeenCalledWith('expenses', 'test-expense-id-2');
  });

  it('blocks synchronous double-clicks via inFlightIdsRef', async () => {
    let resolveConfirm: (value: { success: boolean }) => void;
    hoisted.confirmFn.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveConfirm = resolve;
        })
    );
    hoisted.queryResult = { receipts: [draft], nextCursor: null };
    render(<ReceiptDraftsList />);

    const saveButton = screen.getByText('Save expense');
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);

    await waitFor(() => expect(addExpensesBulk).toHaveBeenCalledTimes(1));
    expect(confirmFn).toHaveBeenCalledTimes(1);

    resolveConfirm!({ success: true });

    await waitFor(() => {
      expect(hapticTrigger).toHaveBeenCalledWith('success');
    });
    expect(addExpensesBulk).toHaveBeenCalledTimes(1);
  });
});

