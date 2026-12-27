'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useHaptic } from '@/hooks/use-haptic';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { extractReceiptErrorMessage } from '@/lib/receipt/answer-validation';
import type { Question } from '../../../convex/lib/receipt/types';

export type ReceiptVerifySheetProps = {
  isOpen: boolean;
  questions: Question[];
  /** Resolves only after the answer has been applied to the draft. */
  onAnswer: (answers: Record<string, string>) => Promise<void> | void;
  /** All questions answered — the draft may be completed and saved. */
  onFinish: () => void;
  /** Cancel/Skip — abandon the draft; must never write an expense. */
  onCancel: () => void;
};

export function ReceiptVerifySheet({
  isOpen,
  questions,
  onAnswer,
  onFinish,
  onCancel,
}: ReceiptVerifySheetProps) {
  const [inputValue, setInputValue] = useState('');
  // Track answers raised in this sheet session. The server regenerates the
  // questions array after every answer (answered fields drop out), so an
  // index into the prop would point at a different/shorter list and skip the
  // next question. Filtering by answered field keeps the flow stable whether
  // the parent shrinks the array, keeps it, or replaces it.
  const [answeredFields, setAnsweredFields] = useState<Set<string>>(() => new Set());
  const answeredRef = useRef<Set<string>>(answeredFields);
  const questionsRef = useRef<Question[]>(questions);
  questionsRef.current = questions;
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const haptic = useHaptic();

  useEffect(() => {
    if (!isOpen) {
      const reset = new Set<string>();
      answeredRef.current = reset;
      setAnsweredFields(reset);
      setInputValue('');
      setSubmitting(false);
      setSubmitError(null);
    }
  }, [isOpen]);

  const visibleQuestions = questions.filter((q) => !answeredFields.has(q.field));
  const showSheet = isOpen && visibleQuestions.length > 0;
  const currentQ = showSheet ? visibleQuestions[0] : undefined;

  const handleSubmit = async (val: string) => {
    if (!currentQ || submitting) return;
    const field = currentQ.field;
    setSubmitError(null);
    setSubmitting(true);
    haptic.trigger('selection');
    try {
      // Await the answer before advancing or finishing. Otherwise the last
      // correction can be shadowed by the stale draft captured by onFinish.
      await onAnswer({ [field]: val });
      if (!isOpenRef.current) return;
      const nextAnswered = new Set(answeredRef.current);
      nextAnswered.add(field);
      answeredRef.current = nextAnswered;
      setAnsweredFields(nextAnswered);
      setInputValue('');
      // Compute remaining from the freshest prop (post-answer server list if it
      // already re-rendered, otherwise the in-flight one minus this answer).
      const remaining = questionsRef.current.filter((q) => !nextAnswered.has(q.field));
      if (remaining.length === 0) {
        onFinish();
      }
    } catch (err: unknown) {
      if (!isOpenRef.current) return;
      setSubmitError(extractReceiptErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelOrSkip = () => {
    setSubmitError(null);
    haptic.trigger('light');
    onCancel();
  };

  const headingId = useId();
  const errorId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus({
    isOpen: showSheet,
    dialogRef,
    onEscape: handleCancelOrSkip,
    focusResetKey: currentQ ? `${currentQ.field}:${currentQ.kind}` : '',
  });

  return (
    <AnimatePresence>
      {showSheet && currentQ && (
        <motion.div
          key="receipt-verify-sheet"
          ref={dialogRef}
          tabIndex={-1}
          initial={{ y: '100%', opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: '100%', opacity: 0 }}
          transition={{
            type: 'spring',
            stiffness: 380,
            damping: 30,
          }}
          className="fixed inset-x-0 bottom-0 z-50 rounded-t-2xl bg-[var(--surface-layer-2)] border-t border-[var(--gold-border-soft)] p-6 text-[var(--text-1)] shadow-[var(--specular-top-elevated),var(--shadow-card)] backdrop-blur-md outline-none"
          role="dialog"
          aria-modal="true"
          aria-labelledby={headingId}
        >
          {/* Drag Handle */}
          <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-white/20" />

          {/* Step Indicator Progression Dots */}
          {visibleQuestions.length + answeredFields.size > 1 && (
            <div
              className="mb-4 flex items-center justify-center gap-1.5"
              aria-label={`Step ${answeredFields.size + 1} of ${visibleQuestions.length + answeredFields.size}`}
            >
              {Array.from({ length: visibleQuestions.length + answeredFields.size }, (_, idx) => (
                <div
                  key={idx}
                  className={`h-1.5 rounded-full transition-all duration-300 ${
                    idx === answeredFields.size
                      ? 'w-6 bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]'
                      : idx < answeredFields.size
                        ? 'w-2 bg-[var(--accent)]/50'
                        : 'w-2 bg-white/20'
                  }`}
                />
              ))}
            </div>
          )}

          <h2 id={headingId} className="mb-2 text-lg font-bold">{currentQ.prompt}</h2>

          {submitError && (
            <p
              id={errorId}
              role="alert"
              className="mt-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-300"
            >
              {submitError}
            </p>
          )}

          {currentQ.kind === 'choice' && (
            <div className="mt-4 space-y-2.5">
              {currentQ.options.map((opt, idx) => (
                <button
                  key={`${opt.value}-${idx}`}
                  type="button"
                  disabled={submitting}
                  className="w-full min-h-[48px] rounded-xl bg-[var(--surface-layer-3)] border border-[var(--border-neutral)] hover:border-[var(--accent)] px-4 py-3 text-left transition-colors active:duration-[25ms] active:scale-[0.985] cursor-pointer disabled:opacity-50"
                  onClick={() => void handleSubmit(opt.value)}
                >
                  <span className="block text-sm font-semibold text-[var(--text-1)]">
                    {opt.label}
                  </span>
                  {opt.evidence && (
                    <span className="mt-0.5 block text-xs font-mono text-[var(--text-muted)]">
                      {opt.evidence}
                    </span>
                  )}
                </button>
              ))}
              <button
                type="button"
                className="w-full min-h-[48px] rounded-xl bg-[var(--surface-layer-3)] px-4 text-[var(--text-muted)] hover:text-white border border-[var(--border-neutral)] active:duration-[25ms] active:scale-[0.985] cursor-pointer"
                onClick={handleCancelOrSkip}
              >
                Cancel
              </button>
            </div>
          )}

          {currentQ.kind === 'confirm' && (
            <div className="mt-4 flex gap-3">
              <button
                type="button"
                disabled={submitting}
                className="flex-1 min-h-[48px] rounded-xl bg-[var(--accent)] font-semibold text-[var(--accent-ink)] hover:brightness-110 active:duration-[25ms] active:translate-y-[1px] active:scale-[0.985] cursor-pointer disabled:opacity-50"
                onClick={() => void handleSubmit(currentQ.value)}
              >
                Confirm
              </button>
              <button
                type="button"
                className="min-h-[48px] rounded-xl bg-[var(--surface-layer-3)] px-4 text-[var(--text-muted)] hover:text-white border border-[var(--border-neutral)] active:duration-[25ms] active:scale-[0.985] cursor-pointer"
                onClick={handleCancelOrSkip}
              >
                Cancel
              </button>
            </div>
          )}

          {currentQ.kind === 'entry' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSubmit(inputValue);
              }}
              className="mt-4 space-y-3"
            >
              <input
                type="text"
                inputMode={currentQ.inputType === 'amount' ? 'decimal' : 'text'}
                value={inputValue}
                onChange={(e) => {
                  setInputValue(e.target.value);
                  if (submitError) setSubmitError(null);
                }}
                aria-invalid={submitError ? true : undefined}
                aria-describedby={submitError ? errorId : undefined}
                className="w-full min-h-[48px] rounded-xl bg-[var(--surface-layer-3)] px-4 text-[var(--text-1)] border border-[var(--border-neutral)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)] font-mono tabular-nums shadow-[var(--specular-top-subtle)]"
                placeholder="Type value..."
                autoFocus
              />
              <div className="flex gap-3">
                <button
                  type="submit"
                  disabled={submitting}
                  className="flex-1 min-h-[48px] rounded-xl bg-[var(--accent)] font-semibold text-[var(--accent-ink)] hover:brightness-110 active:duration-[25ms] active:translate-y-[1px] active:scale-[0.985] cursor-pointer disabled:opacity-50"
                >
                  Submit
                </button>
                <button
                  type="button"
                  className="min-h-[48px] rounded-xl bg-[var(--surface-layer-3)] px-4 text-[var(--text-muted)] hover:text-white border border-[var(--border-neutral)] active:duration-[25ms] active:scale-[0.985] cursor-pointer"
                  onClick={handleCancelOrSkip}
                >
                  Skip
                </button>
              </div>
            </form>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
