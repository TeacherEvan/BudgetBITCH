// src/components/dashboard/weekly-reflection-card.tsx
'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Heart, Send, CheckCircle2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { usePsychologyStorage } from '@/hooks/use-psychology-storage';

export const WEEKLY_REFLECTION_DISMISS_KEY = 'bb:weekly-reflection-dismissed:v1';
// Matches isWeeklyReflectionDue's 6.5-day weekly cadence so a dismissal hides
// this week's check-in and naturally re-prompts next week.
const WEEKLY_DISMISS_TTL_MS = 6.5 * 24 * 60 * 60 * 1000;

function readWeeklyDismissed(now = Date.now()): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(WEEKLY_REFLECTION_DISMISS_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { v?: unknown; dismissedAt?: unknown } | null;
    if (
      !parsed ||
      parsed.v !== 1 ||
      typeof parsed.dismissedAt !== 'number' ||
      !Number.isFinite(parsed.dismissedAt)
    ) {
      return false;
    }
    return now - parsed.dismissedAt < WEEKLY_DISMISS_TTL_MS;
  } catch {
    return false;
  }
}

function writeWeeklyDismissed(now = Date.now()): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      WEEKLY_REFLECTION_DISMISS_KEY,
      JSON.stringify({ v: 1, dismissedAt: now }),
    );
  } catch {
    // Ignore storage failures (private mode / quota exceeded)
  }
}

export function WeeklyReflectionCard() {
  const { reflectionDue, saveReflection } = usePsychologyStorage();
  const [dismissed, setDismissed] = useState(false);
  const [sentiment, setSentiment] = useState<'peaceful' | 'stretched' | 'overwhelmed'>('peaceful');
  const [celebration, setCelebration] = useState('');
  const [intention, setIntention] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idPrefix = useId();
  const celebrationId = `${idPrefix}-celebration`;
  const intentionId = `${idPrefix}-intention`;

  // F37: read persisted dismiss state after mount so SSR and initial client render match.
  useEffect(() => {
    if (readWeeklyDismissed()) {
      setDismissed(true);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
    };
  }, []);

  if (!reflectionDue || dismissed) return null;

  const handleDismiss = () => {
    writeWeeklyDismissed();
    setDismissed(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    saveReflection({
      sentiment,
      celebrationNote: celebration || 'Mindful logging consistency',
      focalIntention: intention || 'Keep discretionary burn paced',
    });
    setSubmitted(true);
    if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
    dismissTimerRef.current = setTimeout(() => {
      setDismissed(true);
    }, 2500);
  };

  return (
    <div
      data-testid="weekly-reflection-card"
      className="relative overflow-hidden rounded-2xl border border-amber-400/30 bg-gradient-to-r from-amber-500/10 via-neutral-900 to-amber-950/20 p-5 shadow-xl text-left mb-4"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-400/20 text-amber-400">
            <Heart className="h-4 w-4" />
          </span>
          <span className="text-xs font-bold uppercase tracking-wider text-amber-400">
            Weekly Mindful Check-In (Shame-Free)
          </span>
        </div>

        <button
          type="button"
          onClick={handleDismiss}
          className="text-white/40 hover:text-white transition-colors"
          aria-label="Dismiss check-in"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <AnimatePresence mode="wait">
        {submitted ? (
          <motion.div
            key="submitted"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="py-4 flex items-center gap-3 text-emerald-400 text-sm font-semibold"
          >
            <CheckCircle2 className="h-5 w-5" />
            <span>Thank you for checking in with yourself. Intention set for the week!</span>
          </motion.div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <p className="text-xs text-white/80">
              How did your relationship with money feel over the past 7 days?
            </p>

            {/* Sentiment Choices */}
            <div className="grid grid-cols-3 gap-2">
              {[
                { key: 'peaceful', label: '🟢 Peaceful & In Control' },
                { key: 'stretched', label: '🟡 A Bit Stretched' },
                { key: 'overwhelmed', label: '🔴 Anxious / Overwhelmed' },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={sentiment === opt.key}
                  onClick={() => setSentiment(opt.key as 'peaceful' | 'stretched' | 'overwhelmed')}
                  className={`rounded-xl p-2.5 text-xs font-semibold border transition-all text-center ${
                    sentiment === opt.key
                      ? 'border-amber-400 bg-amber-400/20 text-white'
                      : 'border-white/10 bg-white/5 text-white/60 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Intention Input */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor={celebrationId}
                  className="block text-[10px] font-bold uppercase tracking-wider text-white/50 mb-1"
                >
                  One Win or Celebration:
                </label>
                <input
                  id={celebrationId}
                  type="text"
                  placeholder="e.g. Cooked meals at home 4 nights"
                  value={celebration}
                  onChange={(e) => setCelebration(e.target.value)}
                  className="w-full rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-xs text-white placeholder-white/30 focus:border-amber-400 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor={intentionId}
                  className="block text-[10px] font-bold uppercase tracking-wider text-white/50 mb-1"
                >
                  One Small Intention This Week:
                </label>
                <input
                  id={intentionId}
                  type="text"
                  placeholder="e.g. Pause 24h before any online purchase"
                  value={intention}
                  onChange={(e) => setIntention(e.target.value)}
                  className="w-full rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-xs text-white placeholder-white/30 focus:border-amber-400 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="submit"
                size="sm"
                className="bg-amber-400 hover:bg-amber-300 text-black text-xs font-bold flex items-center gap-1.5"
              >
                <Send className="h-3 w-3" />
                <span>Save Reflection</span>
              </Button>
            </div>
          </form>
        )}
      </AnimatePresence>
    </div>
  );
}
