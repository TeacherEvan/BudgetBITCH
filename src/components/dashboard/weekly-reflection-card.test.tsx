// src/components/dashboard/weekly-reflection-card.test.tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  WeeklyReflectionCard,
  WEEKLY_REFLECTION_DISMISS_KEY,
} from './weekly-reflection-card';

const mockSaveReflection = vi.fn();

vi.mock('@/hooks/use-psychology-storage', () => ({
  usePsychologyStorage: () => ({
    reflectionDue: true,
    saveReflection: mockSaveReflection,
  }),
}));

describe('WeeklyReflectionCard', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it('renders check-in options and submits reflection', () => {
    render(<WeeklyReflectionCard />);

    expect(screen.getByText(/Weekly Mindful Check-In/)).toBeInTheDocument();
    expect(screen.getByText(/Peaceful & In Control/)).toBeInTheDocument();

    const saveBtn = screen.getByText('Save Reflection');
    fireEvent.click(saveBtn);

    expect(mockSaveReflection).toHaveBeenCalled();
    expect(screen.getByText(/Thank you for checking in with yourself/)).toBeInTheDocument();
  });

  it('clears the auto-dismiss timer on unmount', () => {
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const { unmount } = render(<WeeklyReflectionCard />);

    fireEvent.click(screen.getByText('Save Reflection'));
    const callsAfterSubmit = clearSpy.mock.calls.length;
    unmount();

    expect(clearSpy.mock.calls.length).toBeGreaterThan(callsAfterSubmit);
    clearSpy.mockRestore();
  });

  it('associates form labels with their inputs and submits typed values (F37)', () => {
    render(<WeeklyReflectionCard />);

    const celebrationInput = screen.getByLabelText(/One Win or Celebration/i);
    const intentionInput = screen.getByLabelText(/One Small Intention This Week/i);
    fireEvent.change(celebrationInput, { target: { value: 'Made lunch all week' } });
    fireEvent.change(intentionInput, { target: { value: 'Skip impulse deliveries' } });
    fireEvent.click(screen.getByText('Save Reflection'));

    expect(mockSaveReflection).toHaveBeenCalledWith({
      sentiment: 'peaceful',
      celebrationNote: 'Made lunch all week',
      focalIntention: 'Skip impulse deliveries',
    });
  });

  it('persists dismiss state under a versioned localStorage key across remounts (F37)', async () => {
    const { unmount } = render(<WeeklyReflectionCard />);

    fireEvent.click(screen.getByRole('button', { name: /dismiss check-in/i }));
    expect(screen.queryByTestId('weekly-reflection-card')).not.toBeInTheDocument();

    const stored = JSON.parse(localStorage.getItem(WEEKLY_REFLECTION_DISMISS_KEY) || '{}');
    expect(stored.v).toBe(1);
    expect(typeof stored.dismissedAt).toBe('number');

    unmount();
    render(<WeeklyReflectionCard />);
    await waitFor(() => {
      expect(screen.queryByTestId('weekly-reflection-card')).not.toBeInTheDocument();
    });
  });

  it('ignores expired or corrupt dismiss entries in localStorage (F37)', () => {
    localStorage.setItem(WEEKLY_REFLECTION_DISMISS_KEY, '{not-json');
    const { unmount } = render(<WeeklyReflectionCard />);
    expect(screen.getByTestId('weekly-reflection-card')).toBeInTheDocument();
    unmount();

    const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
    localStorage.setItem(
      WEEKLY_REFLECTION_DISMISS_KEY,
      JSON.stringify({ v: 1, dismissedAt: eightDaysAgo }),
    );
    render(<WeeklyReflectionCard />);
    expect(screen.getByTestId('weekly-reflection-card')).toBeInTheDocument();
  });

  it('degrades gracefully when localStorage throws on read/write (F37)', () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });

    try {
      render(<WeeklyReflectionCard />);
      expect(screen.getByTestId('weekly-reflection-card')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /dismiss check-in/i }));
      expect(screen.queryByTestId('weekly-reflection-card')).not.toBeInTheDocument();
    } finally {
      getSpy.mockRestore();
      setSpy.mockRestore();
    }
  });
});
