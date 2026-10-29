'use client';

/**
 * Search the people an organizer knows, as they type (TASK-170 · `EVT-11`;
 * shared with TASK-171's co-host form, `EVT-14`).
 *
 * One BFF route, `/api/events/:eventId/invitee-suggestions`, answers both the
 * participants picker and the co-host picker — the same sources, the same
 * block rule — so the two can never offer different people. Until two
 * characters are typed the server's first page (`initial`) is shown; after a
 * short pause the answer replaces it, and a reply that arrives after a newer
 * keystroke is dropped.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { InviteeSuggestionListSchema, type InviteeSuggestion } from '@jeiger/contracts';

/** Fewer typed characters than this shows the first page instead of searching. */
export const MIN_QUERY_LENGTH = 2;
/** How long typing must pause before a search goes out. */
export const TYPING_PAUSE_MS = 300;

export interface InviteeSearch {
  readonly query: string;
  readonly type: (text: string) => void;
  /** The people to show: the search's answer, or the first page before one. */
  readonly people: readonly InviteeSuggestion[];
  /** Whether a search has answered (so "nobody" means "nobody by that name"). */
  readonly searched: boolean;
  readonly searching: boolean;
}

export function useInviteeSearch(
  eventId: string,
  initial: readonly InviteeSuggestion[],
): InviteeSearch {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly InviteeSuggestion[] | undefined>(undefined);
  const [searching, setSearching] = useState(false);
  const latest = useRef('');

  const search = useCallback(
    async (text: string): Promise<void> => {
      const q = text.trim();
      latest.current = q;
      setSearching(true);
      try {
        const params = new URLSearchParams({ q });
        const response = await fetch(
          `/api/events/${encodeURIComponent(eventId)}/invitee-suggestions?${params.toString()}`,
        );
        const parsed = response.ok
          ? InviteeSuggestionListSchema.safeParse(await response.json())
          : undefined;
        if (latest.current === q) setFound(parsed?.success === true ? parsed.data.items : []);
      } catch {
        if (latest.current === q) setFound([]);
      } finally {
        if (latest.current === q) setSearching(false);
      }
    },
    [eventId],
  );

  const type = useCallback((text: string): void => {
    setQuery(text);
    if (text.trim().length >= MIN_QUERY_LENGTH) return;
    latest.current = '';
    setFound(undefined);
    setSearching(false);
  }, []);

  useEffect(() => {
    if (query.trim().length < MIN_QUERY_LENGTH) return;
    const pause = setTimeout(() => void search(query), TYPING_PAUSE_MS);
    return () => clearTimeout(pause);
  }, [query, search]);

  return { query, type, people: found ?? initial, searched: found !== undefined, searching };
}
