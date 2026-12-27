import { describe, expect, test } from 'vitest';
import { ConvexError } from 'convex/values';
import {
  extractReceiptErrorMessage,
  normalizeAnswerDate,
  stripInvalidAnswersForRetry,
} from './answer-validation';

describe('answer-validation', () => {
  describe('normalizeAnswerDate', () => {
    test('trims ISO dates and normalizes slash/dash/month-name shapes with locale hint', () => {
      expect(normalizeAnswerDate(' 2026-08-01 ')).toBe('2026-08-01');
      expect(normalizeAnswerDate('25/08/2026')).toBe('2026-08-25');
      expect(normalizeAnswerDate('2026/08/01')).toBe('2026-08-01');
      expect(normalizeAnswerDate('01/08/2026', 'ZAR')).toBe('2026-08-01');
      expect(normalizeAnswerDate('01/08/2026', 'USD')).toBe('2026-01-08');
      expect(normalizeAnswerDate('01-Aug-2026')).toBe('2026-08-01');
    });

    test('returns null for blank, malformed, single-digit, embedded, or future dates', () => {
      for (const bad of [
        '   ',
        'not-a-date',
        '99/99/9999',
        '31/02/2026',
        '2099-01-01',
        'foo 2026-01-15',
        '1/8/2026',
        '2026-8-1',
      ]) {
        expect(normalizeAnswerDate(bad)).toBeNull();
      }
    });
  });

  describe('extractReceiptErrorMessage', () => {
    test('prefers ConvexError data string and object data.message', () => {
      expect(
        extractReceiptErrorMessage(new ConvexError('Invalid date for answer: 1/8/2026')),
      ).toBe('Invalid date for answer: 1/8/2026');

      expect(
        extractReceiptErrorMessage({
          data: { message: 'Structured date error' },
          message: '[CONVEX M(receipts:answer)] Server Error',
        }),
      ).toBe('Structured date error');
    });

    test('unwraps verbose server ConvexError traces, prefixes, plain errors, and falls back', () => {
      expect(
        extractReceiptErrorMessage(
          new Error(
            '[CONVEX M(receipts:answer)] Server Error\nUncaught ConvexError: Invalid date for answer: bad\n  at handler',
          ),
        ),
      ).toBe('Invalid date for answer: bad');

      expect(
        extractReceiptErrorMessage(new Error('ConvexError: Invalid date for answer: 2099-01-01')),
      ).toBe('Invalid date for answer: 2099-01-01');

      expect(extractReceiptErrorMessage(new Error('network down'))).toBe('network down');
      expect(extractReceiptErrorMessage(null)).toBe('Could not save answer. Please try again.');
      expect(extractReceiptErrorMessage('', 'fallback')).toBe('fallback');
    });
  });

  describe('stripInvalidAnswersForRetry', () => {
    test('strips only the invalid date key and preserves other answers', () => {
      const result = stripInvalidAnswersForRetry(
        { date: '99/99/9999', merchant: 'CHECKERS' },
        new ConvexError('Invalid date for answer: 99/99/9999'),
      );
      expect(result).toEqual({ changed: true, nextAnswers: { merchant: 'CHECKERS' } });
    });

    test('returns undefined nextAnswers when the invalid date was the only answer', () => {
      const result = stripInvalidAnswersForRetry(
        { date: 'bad' },
        new ConvexError('Invalid date for answer: bad'),
      );
      expect(result).toEqual({ changed: true, nextAnswers: undefined });
    });

    test('strips offending field on invalid value error and drops whole answers on shape errors', () => {
      expect(
        stripInvalidAnswersForRetry(
          { total: 'bad', merchant: 'SHOP' },
          new ConvexError('Invalid value for answer total'),
        ),
      ).toEqual({ changed: true, nextAnswers: { merchant: 'SHOP' } });

      expect(
        stripInvalidAnswersForRetry(
          { merchant: 'SHOP' },
          new ConvexError('answers must be an object of field: value pairs'),
        ),
      ).toEqual({ changed: true, nextAnswers: undefined });

      expect(
        stripInvalidAnswersForRetry(
          { merchant: 'SHOP' },
          new ConvexError('answers payload has too many fields'),
        ),
      ).toEqual({ changed: true, nextAnswers: undefined });
    });

    test('does not strip answers on auth, network, or unrelated errors', () => {
      const answers = { date: '2026-08-01', merchant: 'CHECKERS' };
      expect(
        stripInvalidAnswersForRetry(answers, new ConvexError('Authentication required')),
      ).toEqual({ changed: false, nextAnswers: undefined });
      expect(
        stripInvalidAnswersForRetry(answers, new Error('network unavailable')),
      ).toEqual({ changed: false, nextAnswers: undefined });
      expect(
        stripInvalidAnswersForRetry(undefined, new ConvexError('Invalid date for answer: x')),
      ).toEqual({ changed: false, nextAnswers: undefined });
    });
  });
});
