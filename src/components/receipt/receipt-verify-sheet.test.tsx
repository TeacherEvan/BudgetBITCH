import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, expect, test, vi, beforeEach } from 'vitest';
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
});
