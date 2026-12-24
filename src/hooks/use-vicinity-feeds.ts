'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useResolvedLocation } from './use-resolved-location';
import { NewsItem } from '@/lib/types/budget';

interface VicinityFeedResult {
  items: NewsItem[];
  loading: boolean;
  error: string | null;
  lastUpdated: number | null;
  refresh: () => Promise<void>;
}

const CACHE_KEY = 'bb:vicinityNewsCache';
const CACHE_TTL = 6 * 60 * 60 * 1000; // 6 hours

export function useVicinityFeeds(locale: string): VicinityFeedResult {
  const { location, country } = useResolvedLocation();
  const [items, setItems] = useState<NewsItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const isFetchingRef = useRef(false);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Monotonic request token: a newer fetch (or unmount) invalidates older ones
  // so a slow response cannot setState after unmount or overwrite fresher data.
  const requestSeqRef = useRef(0);

  const fetchNews = useCallback(async () => {
    if (!location || isFetchingRef.current) {
      if (!location) {
        setItems([]);
        setLoading(false);
      }
      return;
    }

    isFetchingRef.current = true;
    const seq = ++requestSeqRef.current;

    try {
      setLoading(true);
      const params = new URLSearchParams({
        lat: location.lat.toString(),
        lon: location.lon.toString(),
        locale,
        country: country || '',
      });

      const res = await fetch(`/api/news/vicinity?${params.toString()}`, {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });

      if (!res.ok) throw new Error('Failed to fetch vicinity news');

      const data = await res.json();
      if (seq !== requestSeqRef.current) return;

      const sorted = (data.items || []).sort((a: NewsItem, b: NewsItem) => {
        if (a.actionable && !b.actionable) return -1;
        if (!a.actionable && b.actionable) return 1;
        return new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime();
      });

      setItems(sorted.slice(0, 10));
      setLastUpdated(Date.now());
      setError(null);

      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ items: sorted, timestamp: Date.now(), locale }));
      } catch {
        // Quota exceeded or storage blocked (private mode) — cache is best-effort.
      }
    } catch {
      if (seq !== requestSeqRef.current) return;
      setError('Failed to load news');
      try {
        const cached = localStorage.getItem(CACHE_KEY);
        if (cached) {
          const { items, timestamp } = JSON.parse(cached);
          if (Date.now() - timestamp < CACHE_TTL * 2) {
            setItems(items.slice(0, 10));
          }
        }
      } catch {
        // ignore blocked storage / corrupted local storage cache
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
        isFetchingRef.current = false;
      }
    }
  }, [location, locale, country]);

  // Invalidate any in-flight request on unmount so it cannot setState afterwards.
  useEffect(() => {
    const seqRef = requestSeqRef;
    const fetchingRef = isFetchingRef;
    return () => {
      seqRef.current++;
      fetchingRef.current = false;
    };
  }, []);

  // Use a ref to track if we've already fetched for the current location
  const fetchedLocationRef = useRef<string | null>(null);

  useEffect(() => {
    const locationKey = location ? `${location.lat},${location.lon},${locale},${country || ''}` : null;
    
    if (locationKey && locationKey !== fetchedLocationRef.current) {
      fetchedLocationRef.current = locationKey;
      fetchNews();
    } else if (!location) {
      // Use setTimeout to avoid setState in effect
      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
      clearTimerRef.current = setTimeout(() => {
        setItems([]);
        setLoading(false);
        fetchedLocationRef.current = null;
      }, 0);
    }
    return () => {
      if (clearTimerRef.current) {
        clearTimeout(clearTimerRef.current);
        clearTimerRef.current = null;
      }
    };
  }, [location, locale, country, fetchNews]);

  return { items, loading, error, lastUpdated, refresh: fetchNews };
}