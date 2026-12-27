import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, expect, test, vi, beforeEach } from 'vitest';
import { ConvexError } from 'convex/values';
import { ReceiptVerifySheet } from './receipt-verify-sheet';
import type { Question } from '../../../convex/lib/receipt/types';

const mockTrigger = vi.fn();
vi.mock('@/hooks/use-haptic', () => ({
  useHaptic: () => ({
    trigger: mockTrigger,
  }),
}));

describe('ReceiptVerifySheet component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const confirmQuestion: Question = {
    kind: 'confirm',
    field: 'total',
    prompt: 'Confirm total: 150.00',
    value: '150.00',
  };

  const textEntryQuestion: Question = {
    kind: 'entry',
    field: 'merchant',
    prompt: 'Enter merchant name',
    inputType: 'text',
  };

  test('does not render when isOpen is false', () => {
    render(
      <ReceiptVerifySheet
        isOpen={false}
        questions={[confirmQuestion]}
        onAnswer={vi.fn()}
        onFinish={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('does not render when questions array is empty', () => {
    render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[]}
        onAnswer={vi.fn()}
        onFinish={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('renders confirm question, calls onAnswer with selection haptic, and advances to next question', async () => {
    const onAnswer = vi.fn();
    const onClose = vi.fn();

    render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[confirmQuestion, textEntryQuestion]}
        onAnswer={onAnswer}
        onFinish={onClose}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Confirm total: 150.00')).toBeInTheDocument();

    const confirmBtn = screen.getByRole('button', { name: /confirm/i });
    await act(async () => {
      fireEvent.click(confirmBtn);
    });

    expect(mockTrigger).toHaveBeenCalledWith('selection');
    expect(onAnswer).toHaveBeenCalledWith({ total: '150.00' });
    expect(onClose).not.toHaveBeenCalled();

    // Advances to question 2 (after the answer promise resolves)
    await waitFor(() =>
      expect(screen.getByText('Enter merchant name')).toBeInTheDocument(),
    );
  });

  test('renders text entry question, accepts input, calls onAnswer, and calls onClose after last question', async () => {
    const onAnswer = vi.fn();
    const onClose = vi.fn();

    render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[textEntryQuestion]}
        onAnswer={onAnswer}
        onFinish={onClose}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Enter merchant name')).toBeInTheDocument();

    const input = screen.getByPlaceholderText('Type value...');
    expect(input).toHaveClass('font-mono', 'tabular-nums', 'min-h-[48px]');

    fireEvent.change(input, { target: { value: 'Starbucks' } });
    expect(input).toHaveValue('Starbucks');

    const submitBtn = screen.getByRole('button', { name: /submit/i });
    await act(async () => {
      fireEvent.click(submitBtn);
    });

    expect(mockTrigger).toHaveBeenCalledWith('selection');
    expect(onAnswer).toHaveBeenCalledWith({ merchant: 'Starbucks' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('cancel button on confirm question triggers light haptic and calls onCancel — never onFinish (no expense saved)', () => {
    const onAnswer = vi.fn();
    const onFinish = vi.fn();
    const onCancel = vi.fn();

    render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[confirmQuestion]}
        onAnswer={onAnswer}
        onFinish={onFinish}
        onCancel={onCancel}
      />
    );

    const cancelBtn = screen.getByRole('button', { name: /cancel/i });
    fireEvent.click(cancelBtn);

    expect(mockTrigger).toHaveBeenCalledWith('light');
    expect(onCancel).toHaveBeenCalledTimes(1);
    // Regression guard: the old single onClose routed Cancel to confirmDraft,
    // which wrote the expense. Cancel must never reach the finishing path.
    expect(onFinish).not.toHaveBeenCalled();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  test('skip button on entry question triggers light haptic and calls onCancel — never onFinish (no expense saved)', () => {
    const onAnswer = vi.fn();
    const onFinish = vi.fn();
    const onCancel = vi.fn();

    render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[textEntryQuestion]}
        onAnswer={onAnswer}
        onFinish={onFinish}
        onCancel={onCancel}
      />
    );

    const skipBtn = screen.getByRole('button', { name: /skip/i });
    fireEvent.click(skipBtn);

    expect(mockTrigger).toHaveBeenCalledWith('light');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  test('waits for the last answer to resolve before finishing (no lost final answer)', async () => {
    const order: string[] = [];
    let resolveAnswer: () => void = () => {};
    const onAnswer = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAnswer = resolve;
        }),
    );
    const onFinish = vi.fn(() => order.push('finish'));

    render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[textEntryQuestion]}
        onAnswer={onAnswer}
        onFinish={onFinish}
        onCancel={vi.fn()}
      />
    );

    fireEvent.change(screen.getByPlaceholderText('Type value...'), {
      target: { value: 'Starbucks' },
    });
    fireEvent.click(screen.getByRole('button', { name: /submit/i }));

    expect(onAnswer).toHaveBeenCalledWith({ merchant: 'Starbucks' });
    // The answer is still in flight — finishing early would save a stale draft.
    expect(onFinish).not.toHaveBeenCalled();

    await act(async () => {
      resolveAnswer();
    });
    await waitFor(() => expect(onFinish).toHaveBeenCalledTimes(1));
    expect(order).toEqual(['finish']);
  });

  test('does not skip a question when the parent shrinks the questions array after an answer', async () => {
    const categoryQuestion: Question = {
      kind: 'entry',
      field: 'category',
      prompt: 'Enter category',
      inputType: 'text',
    };
    const onAnswer = vi.fn();
    const onFinish = vi.fn();

    const { rerender } = render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[confirmQuestion, textEntryQuestion, categoryQuestion]}
        onAnswer={onAnswer}
        onFinish={onFinish}
        onCancel={vi.fn()}
      />
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    });
    // The server regenerates questions after every answer — the answered field
    // drops out of the array. Re-rendering with the shrunk list must still show
    // the *next* question, not index past it.
    rerender(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[textEntryQuestion, categoryQuestion]}
        onAnswer={onAnswer}
        onFinish={onFinish}
        onCancel={vi.fn()}
      />
    );

    await waitFor(() =>
      expect(screen.getByText('Enter merchant name')).toBeInTheDocument(),
    );
    expect(onFinish).not.toHaveBeenCalled();
  });

  // F27: choice question kind renders selectable options instead of an empty dialog.
  test('renders choice question options with evidence, submits selected value, and advances/finishes', async () => {
    const choiceQuestion: Question = {
      kind: 'choice',
      field: 'total',
      prompt: 'Which total is correct?',
      options: [
        { value: '120.00', label: '120.00 (Subtotal)', evidence: 'SUBTOTAL 120.00' },
        { value: '129.60', label: '129.60 (Total)' },
      ],
    };
    const onAnswer = vi.fn();
    const onFinish = vi.fn();

    render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[choiceQuestion]}
        onAnswer={onAnswer}
        onFinish={onFinish}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByText('Which total is correct?')).toBeInTheDocument();
    expect(screen.getByText('SUBTOTAL 120.00')).toBeInTheDocument();

    const optBtn = screen.getByRole('button', { name: /129\.60 \(Total\)/i });
    await act(async () => {
      fireEvent.click(optBtn);
    });

    expect(mockTrigger).toHaveBeenCalledWith('selection');
    expect(onAnswer).toHaveBeenCalledWith({ total: '129.60' });
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  test('cancel button on choice question calls onCancel and never onFinish or onAnswer', () => {
    const choiceQuestion: Question = {
      kind: 'choice',
      field: 'total',
      prompt: 'Which total is correct?',
      options: [{ value: '10.00', label: '10.00' }],
    };
    const onAnswer = vi.fn();
    const onFinish = vi.fn();
    const onCancel = vi.fn();

    render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[choiceQuestion]}
        onAnswer={onAnswer}
        onFinish={onFinish}
        onCancel={onCancel}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(mockTrigger).toHaveBeenCalledWith('light');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  // F34: accessible name, Escape-to-cancel, focus trap, and focus restore.
  test('exposes accessible dialog name matching the question prompt (F34)', () => {
    render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[confirmQuestion]}
        onAnswer={vi.fn()}
        onFinish={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(
      screen.getByRole('dialog', { name: 'Confirm total: 150.00' }),
    ).toBeInTheDocument();
  });

  test('Escape triggers light haptic and calls onCancel — never onFinish (F34)', () => {
    const onCancel = vi.fn();
    const onFinish = vi.fn();

    render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[confirmQuestion]}
        onAnswer={vi.fn()}
        onFinish={onFinish}
        onCancel={onCancel}
      />
    );

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(mockTrigger).toHaveBeenCalledWith('light');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
  });

  test('traps Tab and Shift+Tab focus inside the verify dialog (F34)', () => {
    render(
      <div>
        <button type="button">Outside button</button>
        <ReceiptVerifySheet
          isOpen={true}
          questions={[confirmQuestion]}
          onAnswer={vi.fn()}
          onFinish={vi.fn()}
          onCancel={vi.fn()}
        />
      </div>
    );

    const confirmBtn = screen.getByRole('button', { name: /confirm/i });
    const cancelBtn = screen.getByRole('button', { name: /cancel/i });
    const outsideBtn = screen.getByRole('button', { name: /outside button/i });

    expect(document.activeElement).toBe(confirmBtn);

    cancelBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(confirmBtn);

    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(cancelBtn);

    outsideBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(confirmBtn);
  });

  test('restores focus to the trigger element when the verify dialog closes (F34)', () => {
    const { rerender } = render(
      <div>
        <button type="button">Open verify</button>
        <ReceiptVerifySheet
          isOpen={false}
          questions={[confirmQuestion]}
          onAnswer={vi.fn()}
          onFinish={vi.fn()}
          onCancel={vi.fn()}
        />
      </div>
    );

    const trigger = screen.getByRole('button', { name: /open verify/i });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    rerender(
      <div>
        <button type="button">Open verify</button>
        <ReceiptVerifySheet
          isOpen={true}
          questions={[confirmQuestion]}
          onAnswer={vi.fn()}
          onFinish={vi.fn()}
          onCancel={vi.fn()}
        />
      </div>
    );

    expect(document.activeElement).toBe(screen.getByRole('button', { name: /confirm/i }));

    rerender(
      <div>
        <button type="button">Open verify</button>
        <ReceiptVerifySheet
          isOpen={false}
          questions={[confirmQuestion]}
          onAnswer={vi.fn()}
          onFinish={vi.fn()}
          onCancel={vi.fn()}
        />
      </div>
    );

    expect(document.activeElement).toBe(trigger);
  });

  // Guards regression: Pass 6 #1 — rejected onAnswer must surface inline error,
  // keep field unanswered, preserve input, and never call onFinish.
  test('surfaces inline ConvexError when onAnswer rejects without advancing or clearing input', async () => {
    const dateQuestion: Question = {
      kind: 'entry',
      field: 'date',
      prompt: 'Enter date',
      inputType: 'date',
    };
    const onAnswer = vi
      .fn()
      .mockRejectedValueOnce(new ConvexError('Invalid date for answer: 1/8/2026'))
      .mockRejectedValueOnce({
        data: 'Invalid date for answer: bad',
        message: '[CONVEX M(receipts:answer)] Server Error',
      });
    const onFinish = vi.fn();

    render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[dateQuestion]}
        onAnswer={onAnswer}
        onFinish={onFinish}
        onCancel={vi.fn()}
      />
    );

    const input = screen.getByPlaceholderText('Type value...');
    fireEvent.change(input, { target: { value: '1/8/2026' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /submit/i }));
    });

    expect(screen.getByRole('alert')).toHaveTextContent('Invalid date for answer: 1/8/2026');
    expect(screen.getByText('Enter date')).toBeInTheDocument();
    expect(input).toHaveValue('1/8/2026');
    expect(screen.getByRole('button', { name: /submit/i })).not.toBeDisabled();
    expect(onFinish).not.toHaveBeenCalled();

    // Second rejection prefers object `.data` over generic `.message`.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /submit/i }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid date for answer: bad');
    expect(onFinish).not.toHaveBeenCalled();
  });

  test('clears inline submit error on input change, new submission retry, and sheet close', async () => {
    const dateQuestion: Question = {
      kind: 'entry',
      field: 'date',
      prompt: 'Enter date',
      inputType: 'date',
    };
    const onAnswer = vi
      .fn()
      .mockRejectedValueOnce(new ConvexError('Invalid date for answer: 1/8/2026'))
      .mockResolvedValueOnce(undefined);
    const onFinish = vi.fn();

    const { rerender } = render(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[dateQuestion]}
        onAnswer={onAnswer}
        onFinish={onFinish}
        onCancel={vi.fn()}
      />
    );

    const input = screen.getByPlaceholderText('Type value...');
    fireEvent.change(input, { target: { value: '1/8/2026' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /submit/i }));
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();

    // Editing input clears the inline error.
    fireEvent.change(input, { target: { value: '2026-08-01' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Retrying with a valid date succeeds and finishes.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /submit/i }));
    });
    expect(onAnswer).toHaveBeenLastCalledWith({ date: '2026-08-01' });
    expect(onFinish).toHaveBeenCalledTimes(1);

    // Retry on confirm question clears previous error and succeeds.
    const confirmOnAnswer = vi
      .fn()
      .mockRejectedValueOnce(new ConvexError('Server rejected'))
      .mockResolvedValueOnce(undefined);
    const confirmOnFinish = vi.fn();
    rerender(
      <ReceiptVerifySheet
        isOpen={false}
        questions={[confirmQuestion]}
        onAnswer={confirmOnAnswer}
        onFinish={confirmOnFinish}
        onCancel={vi.fn()}
      />
    );
    rerender(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[confirmQuestion]}
        onAnswer={confirmOnAnswer}
        onFinish={confirmOnFinish}
        onCancel={vi.fn()}
      />
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Server rejected');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(confirmOnFinish).toHaveBeenCalledTimes(1);

    // Closing and reopening clears any lingering submit error.
    const closeOnAnswer = vi.fn().mockRejectedValueOnce(new ConvexError('Still failing'));
    rerender(
      <ReceiptVerifySheet
        isOpen={false}
        questions={[confirmQuestion]}
        onAnswer={closeOnAnswer}
        onFinish={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    rerender(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[confirmQuestion]}
        onAnswer={closeOnAnswer}
        onFinish={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Still failing');

    rerender(
      <ReceiptVerifySheet
        isOpen={false}
        questions={[confirmQuestion]}
        onAnswer={closeOnAnswer}
        onFinish={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    rerender(
      <ReceiptVerifySheet
        isOpen={true}
        questions={[confirmQuestion]}
        onAnswer={closeOnAnswer}
        onFinish={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
