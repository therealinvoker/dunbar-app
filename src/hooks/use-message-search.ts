import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import {
  searchMessages as defaultSearchMessages,
  type MessageHit,
  type MessagesSearchOptions,
  type MessagesSearchResult,
} from '@/lib/messages-bridge';

/** Debounce before the FIRST page fires, so we don't scan chat.db on every keystroke. */
const DEBOUNCE_MS = 250;

type MessageSearchFn = (
  query: string,
  opts?: MessagesSearchOptions,
) => Promise<MessagesSearchResult>;

/** Accumulated message-search state for the active query (null = not searched / cleared). */
type State = {
  hits: MessageHit[];
  available: boolean;
  nextCursor: number | null;
  hasMore: boolean;
};

export type UseMessageSearch = {
  /** The accumulated hits for the current query (empty when cleared or nothing matched). */
  hits: MessageHit[];
  /** False when the search bridge is unavailable (native, plain browser) or hasn't run yet. */
  available: boolean;
  /** True when older pages remain to lazy-load. */
  hasMore: boolean;
  /** True while an older page is being fetched (drives a themed loading row). */
  loadingMore: boolean;
  /** Request the next (older) page and APPEND it. Idempotent while a fetch is in flight. */
  loadMore: () => void;
};

/**
 * The contact-scoped message-CONTENT search state machine, extracted from the desktop board so the
 * GLOBAL header search can own message hits (and the board no longer needs a separate search box).
 *
 * Desktop-web only: the desktop Electron preload installs `window.__dunbarMessages`; native has no
 * chat.db access and a plain browser export has no host bridge. Gate with `enabled` (defaults to
 * `Platform.OS === 'web'`) so native never references message search — when disabled the hook is
 * inert (no fetch, empty result).
 *
 * Behavior mirrors the board's prior implementation exactly:
 * - The FIRST page is debounced ({@link DEBOUNCE_MS}); a blank query clears the result.
 * - A monotonic query token drops any first-page or older-page result that resolves after the query
 *   moved on (latest-wins), so a slow page can never append stale hits to a newer search.
 * - A synchronous re-entrancy ref coalesces a burst of `loadMore` calls (from scroll) into one fetch.
 * - Older pages are appended in stable recency order, de-duped by `messageRowId`.
 */
export function useMessageSearch(
  query: string,
  options?: { enabled?: boolean; search?: MessageSearchFn },
): UseMessageSearch {
  const enabled = options?.enabled ?? Platform.OS === 'web';
  const search = options?.search ?? defaultSearchMessages;

  const [result, setResult] = useState<State | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // Monotonic token bumped on every query change: both the first-page effect and the load-more
  // handler capture it and discard any result that resolves after the query has moved on.
  const queryToken = useRef(0);
  // Synchronous re-entrancy guard: scroll can fire a burst of loadMore calls before React commits
  // `loadingMore`, so flip this ref immediately to coalesce them into a single fetch.
  const loadingMoreRef = useRef(false);

  useEffect(() => {
    queryToken.current += 1;
    const token = queryToken.current;
    loadingMoreRef.current = false;
    // Deliberate synchronous reset of derived pagination state when the query prop changes — a
    // legitimate "reset when input changes" pattern. React-Compiler's set-state-in-effect rule flags
    // it, but the debounce/latest-wins flow relies on it.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional pagination reset on query change
    setLoadingMore(false);

    const trimmed = enabled ? query.trim() : '';
    if (!trimmed) {
      setResult(null);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      void search(trimmed).then((r) => {
        if (cancelled || token !== queryToken.current) return;
        setResult({
          hits: r.hits ?? [],
          available: r.available,
          nextCursor: r.nextCursor ?? null,
          hasMore: r.hasMore ?? false,
        });
      });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, enabled, search]);

  const loadMore = useCallback(() => {
    if (!enabled) return;
    const trimmed = query.trim();
    if (!trimmed) return;
    if (loadingMoreRef.current) return;
    if (!result || !result.hasMore || result.nextCursor == null) return;

    const token = queryToken.current;
    const cursor = result.nextCursor;
    loadingMoreRef.current = true;
    setLoadingMore(true);

    void search(trimmed, { beforeMacSeconds: cursor }).then(
      (r) => {
        loadingMoreRef.current = false;
        if (token !== queryToken.current) {
          setLoadingMore(false);
          return;
        }
        setResult((prev) => {
          if (!prev) return prev;
          const seen = new Set(prev.hits.map((h) => h.messageRowId));
          const appended = (r.hits ?? []).filter((h) => !seen.has(h.messageRowId));
          return {
            hits: [...prev.hits, ...appended],
            available: r.available,
            nextCursor: r.nextCursor ?? null,
            hasMore: r.hasMore ?? false,
          };
        });
        setLoadingMore(false);
      },
      () => {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      },
    );
  }, [enabled, query, result, search]);

  return {
    hits: result?.hits ?? [],
    available: result?.available ?? false,
    hasMore: result?.hasMore ?? false,
    loadingMore,
    loadMore,
  };
}
