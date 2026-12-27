import { parseDate } from '../../../convex/lib/receipt/currency';

const DATE_CANDIDATE_RE =
  /^\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}$|^\d{1,2}[-\s/]+[A-Za-z]{3}[-\s/]+\d{4}$/;

/**
 * Mirrors `convex/receipts/constants.ts:validateDate` so client-side date
 * checks reject the same invalid or future dates before queueing offline.
 */
function validateIsoCalendarDate(date: string): string | null {
  const match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const [, year, month, day] = match.map(Number);
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null;
  }
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (d > tomorrow) return null;
  return date;
}

/**
 * Validate and normalize a user-entered receipt `date` answer using the same
 * accepted shapes as `convex/receipts/scrapeBot.ts:validateAnswers`.
 * Returns normalized `YYYY-MM-DD`, or `null` when blank/invalid.
 */
export function normalizeAnswerDate(raw: string, currencyHint?: string): string | null {
  const trimmed = raw.slice(0, 200).trim();
  if (!trimmed) return null;

  const iso = validateIsoCalendarDate(trimmed);
  if (iso !== null) return iso;

  if (DATE_CANDIDATE_RE.test(trimmed)) {
    const normalized = parseDate(
      trimmed,
      currencyHint?.trim().toUpperCase().slice(0, 8) || 'USD',
    );
    if (normalized !== null) {
      return validateIsoCalendarDate(normalized);
    }
  }

  return null;
}

/**
 * Extract a readable message from a `ConvexError`, wrapped server error, or
 * standard `Error` instance.
 */
export function extractReceiptErrorMessage(
  err: unknown,
  fallback = 'Could not save answer. Please try again.',
): string {
  let raw = '';
  if (err && typeof err === 'object') {
    const data = (err as { data?: unknown }).data;
    if (typeof data === 'string' && data.trim()) {
      raw = data;
    } else if (
      data &&
      typeof data === 'object' &&
      typeof (data as { message?: unknown }).message === 'string' &&
      (data as { message: string }).message.trim()
    ) {
      raw = (data as { message: string }).message;
    } else if (err instanceof Error && err.message.trim()) {
      raw = err.message;
    } else if (
      typeof (err as { message?: unknown }).message === 'string' &&
      (err as { message: string }).message.trim()
    ) {
      raw = (err as { message: string }).message;
    }
  } else if (typeof err === 'string' && err.trim()) {
    raw = err;
  }

  if (!raw) return fallback;

  const uncaughtMatch = raw.match(/Uncaught ConvexError:\s*([^\n]+)/);
  const unwrapped = uncaughtMatch ? uncaughtMatch[1] : raw;
  const cleaned = unwrapped.replace(/^ConvexError:\s*/i, '').trim();
  return cleaned || fallback;
}

/**
 * Strip non-retryable answer validation fields from a queued offline draft so
 * `flushOfflineDrafts` can retry once instead of wedging forever. Never strips
 * answers on auth, network, or unrelated errors.
 */
export function stripInvalidAnswersForRetry(
  answers: unknown,
  err: unknown,
): { changed: boolean; nextAnswers: Record<string, string> | undefined } {
  if (answers === undefined) {
    return { changed: false, nextAnswers: undefined };
  }

  const msg = extractReceiptErrorMessage(err, '');
  if (!msg) {
    return { changed: false, nextAnswers: undefined };
  }

  if (/answers must be an object|answers payload has too many fields/i.test(msg)) {
    return { changed: true, nextAnswers: undefined };
  }

  const isDateErr = /Invalid date for answer:/i.test(msg);
  const fieldErrMatch = msg.match(/Invalid value for answer\s+([^\s.,:;]+)/i);
  if (!isDateErr && !fieldErrMatch) {
    return { changed: false, nextAnswers: undefined };
  }

  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    return { changed: true, nextAnswers: undefined };
  }

  const copy = { ...(answers as Record<string, string>) };
  let removed = false;
  if (isDateErr && 'date' in copy) {
    delete copy.date;
    removed = true;
  }
  if (fieldErrMatch && fieldErrMatch[1] in copy) {
    delete copy[fieldErrMatch[1]];
    removed = true;
  }

  if (!removed) {
    return { changed: false, nextAnswers: undefined };
  }

  return {
    changed: true,
    nextAnswers: Object.keys(copy).length > 0 ? copy : undefined,
  };
}
