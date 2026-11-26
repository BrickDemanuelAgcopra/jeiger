/**
 * Scores entered on the phone and queued until they reach the API (TASK-248 ·
 * `TRN-6`, `TRN-7`; PRD §12 q1402).
 *
 * Every score a player saves becomes a **queued item** first — a client id
 * made once (a UUID from `expo-crypto`, Hermes has no `crypto.randomUUID`),
 * the match and the entries and latest result it showed, and the report — and
 * is then replayed (`POST …/offline-scores`). The same path serves a phone with
 * a signal and one without: online the item is answered at once, offline the
 * request fails with `NetworkError` and the item stays queued for the next
 * Send. The API is idempotent by client id, so an answer lost on the way back
 * is harmless — the next replay of the same item answers the same.
 *
 * Every answered item leaves the queue: applied and matched are done, a
 * conflict is kept **by the API** for the organizer (never overwritten), and a
 * refused one is said and dropped so a corrected score can be entered. Only a
 * request that never reached the API keeps items.
 *
 * The queue lives in the secure store per tournament (the app's one storage,
 * mobile rules) and holds at most `OFFLINE_QUEUE_MAX` items, which keeps the
 * value small enough for the keychain.
 */

import * as Crypto from 'expo-crypto';
import {
  TournamentOfflineScoreItemSchema,
  type GameScore,
  type TournamentMatchDetailView,
  type TournamentOfflineReplayView,
  type TournamentOfflineScoreItem,
} from '@jeiger/contracts';
import { z } from 'zod';

import { loadOfflineScores, saveOfflineScores } from './session/secure-store';

/** The most scores one tournament's queue keeps on the phone. */
export const OFFLINE_QUEUE_MAX = 5;

const QueueSchema = z.array(TournamentOfflineScoreItemSchema).max(OFFLINE_QUEUE_MAX);

/** A queued item for a match as it was shown, with a fresh client id. */
export function queuedItemOf(
  match: Pick<TournamentMatchDetailView, 'id' | 'entryA' | 'entryB' | 'latestResult'>,
  games: readonly GameScore[],
  now: Date,
  clientId: string = Crypto.randomUUID(),
): TournamentOfflineScoreItem | null {
  if (match.entryA === null || match.entryB === null || games.length === 0) return null;
  return {
    clientId,
    matchId: match.id,
    seenResultId: match.latestResult?.id ?? null,
    entryA: match.entryA.id,
    entryB: match.entryB.id,
    report: {
      outcome: 'played',
      games: games.map((game) => ({ a: game.a, b: game.b })),
      winner: null,
    },
    recordedAt: now.toISOString(),
  };
}

/** The boxes of a score form as games, or `null` when a played game is not two whole numbers. */
export function gamesOf(
  boxes: readonly { readonly a: string; readonly b: string }[],
): GameScore[] | null {
  const games: GameScore[] = [];
  for (const box of boxes) {
    const a = box.a.trim();
    const b = box.b.trim();
    if (a === '' && b === '') continue;
    if (!/^\d{1,3}$/u.test(a) || !/^\d{1,3}$/u.test(b)) return null;
    games.push({ a: Number(a), b: Number(b) });
  }
  return games.length === 0 ? null : games;
}

/** The queue with `item` added (a client id already queued is not added twice); `null` when full. */
export function enqueue(
  queue: readonly TournamentOfflineScoreItem[],
  item: TournamentOfflineScoreItem,
): TournamentOfflineScoreItem[] | null {
  if (queue.some((queued) => queued.clientId === item.clientId)) return [...queue];
  if (queue.length >= OFFLINE_QUEUE_MAX) return null;
  return [...queue, item];
}

/** What stays queued after a replay was answered: nothing that got an answer. */
export function afterReplay(
  queue: readonly TournamentOfflineScoreItem[],
  answer: TournamentOfflineReplayView,
): TournamentOfflineScoreItem[] {
  const answered = new Set(answer.results.map((result) => result.clientId));
  return queue.filter((item) => !answered.has(item.clientId));
}

/** The tournament's queue as stored; an unreadable value is an empty queue. */
export async function loadQueue(tournamentId: string): Promise<TournamentOfflineScoreItem[]> {
  const raw = await loadOfflineScores(tournamentId);
  if (raw === null) return [];
  try {
    const parsed = QueueSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export async function saveQueue(
  tournamentId: string,
  queue: readonly TournamentOfflineScoreItem[],
): Promise<void> {
  await saveOfflineScores(tournamentId, queue.length === 0 ? null : JSON.stringify(queue));
}
