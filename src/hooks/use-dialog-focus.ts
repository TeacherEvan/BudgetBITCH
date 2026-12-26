'use client';

import { useEffect, useRef } from 'react';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface UseDialogFocusOptions {
  isOpen: boolean;
  dialogRef: React.RefObject<HTMLElement | null>;
  onEscape: () => void;
  /** Optional key that changes between steps inside an open dialog (e.g. current question) so focus stays inside the dialog without resetting the restore target. */
  focusResetKey?: string;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

function focusFirstInside(container: HTMLElement): void {
  if (container.contains(document.activeElement)) return;
  const focusables = getFocusableElements(container);
  if (focusables.length > 0) {
    focusables[0].focus();
  } else {
    container.focus();
  }
}

/**
 * Shared modal/sheet focus management: moves focus inside on open, traps Tab /
 * Shift+Tab within the dialog, closes on Escape, and restores focus to the
 * previously focused element on close.
 */
export function useDialogFocus({
  isOpen,
  dialogRef,
  onEscape,
  focusResetKey,
}: UseDialogFocusOptions): void {
  const previousActiveElement = useRef<HTMLElement | null>(null);
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!isOpen) return;

    previousActiveElement.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (dialogRef.current) {
      focusFirstInside(dialogRef.current);
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onEscapeRef.current();
        return;
      }

      if (event.key === 'Tab' && dialogRef.current) {
        const container = dialogRef.current;
        const focusables = getFocusableElements(container);
        if (focusables.length === 0) {
          event.preventDefault();
          container.focus();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (!container.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
          return;
        }

        if (event.shiftKey) {
          if (active === first || active === container) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      const prev = previousActiveElement.current;
      previousActiveElement.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [isOpen, dialogRef]);

  useEffect(() => {
    if (!isOpen || !dialogRef.current) return;
    focusFirstInside(dialogRef.current);
  }, [isOpen, dialogRef, focusResetKey]);
}
