/**
 * The call history's rows (`SOC-3`; TASK-104d, the phone's `/messages/calls`).
 *
 * Pure, so the screen's one rule — how a call reads from this person's side —
 * is a unit test rather than a device run. Which side, and how it ended, is
 * `callHistoryEntryOf` from the contracts (the web's history applies the same);
 * this only turns it into the phone's words.
 */

import { callHistoryEntryOf, formatCallDuration, type Call } from '@jeiger/contracts';

import { CALL_KIND_COPY, CALL_OUTCOME_COPY, SOMEONE } from './call-copy';

export interface CallHistoryRow {
  readonly id: string;
  readonly conversationId: string;
  readonly media: Call['media'];
  readonly startedAt: string;
  /** The other person's display name, or "Someone" (hidden, erased). */
  readonly name: string;
  /** "Outgoing video call · 12:05", "Incoming voice call · Missed". */
  readonly summary: string;
  /** A call this person did not pick up: drawn in the danger colour. */
  readonly missed: boolean;
}

/** The ids whose names the rows need, each once. */
export function counterpartIdsOf(calls: readonly Call[], viewerId: string): readonly string[] {
  const ids = new Set<string>();
  for (const call of calls) {
    const id = callHistoryEntryOf(call, viewerId)?.counterpartId;
    if (id != null) ids.add(id);
  }
  return [...ids];
}

/** One row per call the viewer took part in, in the order given (newest first). */
export function callHistoryRows(
  calls: readonly Call[],
  viewerId: string,
  names: ReadonlyMap<string, string | null>,
): readonly CallHistoryRow[] {
  return calls.flatMap((call) => {
    const entry = callHistoryEntryOf(call, viewerId);
    if (entry === null) return [];
    const name = (entry.counterpartId === null ? null : names.get(entry.counterpartId)) ?? SOMEONE;
    const result =
      entry.outcome === 'answered' && call.durationSeconds !== null
        ? formatCallDuration(call.durationSeconds)
        : CALL_OUTCOME_COPY[entry.outcome];
    return [
      {
        id: call.id,
        conversationId: call.conversationId,
        media: call.media,
        startedAt: call.startedAt,
        name,
        summary: `${CALL_KIND_COPY[entry.direction][call.media]} · ${result}`,
        missed: entry.outcome === 'missed',
      },
    ];
  });
}

/** Two pages joined, the newer first, each call once. */
export function appendCalls(shown: readonly Call[], older: readonly Call[]): readonly Call[] {
  const seen = new Set(shown.map((call) => call.id));
  return [...shown, ...older.filter((call) => !seen.has(call.id))];
}
