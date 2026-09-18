/**
 * Pure helpers the dating screens share (P72 · TASK-072).
 *
 * Nothing here *decides* anything the API decides. Who may write first, whether
 * a chat is locked, whether Backtrack has something to undo — every one of those
 * arrives on the wire (`DatingMatch.firstMove`, `.chat`, `DatingSwipeStatus`).
 * What lives here is how a screen *says* them: which sentence key, how long is
 * left, which wallet row. Imported by Server and Client Components alike, so no
 * `server-only` import and no `Date.now()` — the caller passes `now`, which is
 * what lets a countdown's first paint match between server and browser.
 */

import type { ConsumableKind, DatingMatch, OpeningMove, WalletView } from '@jeiger/contracts';

/**
 * One person as a dating card draws them — hydrated on the server from the
 * public profile and gallery (`lib/server/dating.ts`), serialisable across the
 * client boundary, and carrying nothing the privacy rules did not let through.
 */
export interface PersonCard {
  readonly userId: string;
  readonly name: string | null;
  readonly bio: string | null;
  /** The server's own badge labels. */
  readonly badges: readonly string[];
  readonly verified: boolean;
  readonly photo: { readonly url: string; readonly srcSet: string } | null;
  readonly distanceKm: number | null;
  /** Outside the viewer's filters, shown because they ran out ("show others"). */
  readonly relaxed: boolean;
  /** The person's Opening Moves, when their profile shows them. */
  readonly openingMoves: readonly OpeningMove[];
}

/**
 * The sentence key for a match's first-move state, under `dating.matches.firstMove`.
 *
 * Order matters: a move already made ends the question, whoever made it; then a
 * locked chat says why; then the rule.
 */
export type FirstMoveKey =
  'made' | 'you' | 'them' | 'either' | 'bypass' | 'expired' | 'unmatched' | 'mode_off';

export function firstMoveKey(
  match: Pick<DatingMatch, 'status' | 'firstMove' | 'chat'>,
): FirstMoveKey {
  if (match.status === 'unmatched') return 'unmatched';
  if (match.status === 'expired') return 'expired';
  if (match.firstMove.madeAt !== null) return 'made';
  if (match.chat.lock === 'mode_off') return 'mode_off';
  if (match.firstMove.bypass && match.firstMove.mover !== 'either') return 'bypass';
  return match.firstMove.mover;
}

/**
 * Whole minutes left before `expiresAt`, never negative.
 *
 * Minutes rather than a clock time for the reason the P60 notices give: the
 * reader's zone is theirs, and "in 23 h 12 min" is true everywhere.
 */
export function minutesLeft(expiresAt: string, now: Date): number {
  const ms = Date.parse(expiresAt) - now.getTime();
  return ms <= 0 ? 0 : Math.floor(ms / 60_000);
}

/** `{hours, minutes}` for a countdown's copy. */
export function splitMinutes(total: number): { hours: number; minutes: number } {
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}

/** Whether the match's timer is the thing a screen should count down. */
export function timerRunning(
  match: Pick<DatingMatch, 'status' | 'firstMove' | 'pausedAt'>,
): boolean {
  return match.status === 'active' && match.firstMove.madeAt === null && match.pausedAt === null;
}

/** Credits spendable now for one consumable, `null` when the wallet did not answer. */
export function creditsOf(view: WalletView | null, kind: ConsumableKind): number | null {
  if (view === null) return null;
  const row = view.kinds.find((entry) => entry.kind === kind);
  if (row === undefined) return 0;
  // An unlimited grant counts nothing; the screen says "unlimited" instead.
  return row.allowance.unlimited ? Number.POSITIVE_INFINITY : row.available;
}

/** Whether a `details.resetsAt` from a quota refusal is a usable instant. */
export function resetsAtOf(details: Record<string, unknown> | undefined): string | undefined {
  const value = details?.['resetsAt'];
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : undefined;
}

/** The six steps of PDD §6's `can()` pipeline, as a refusal's `reason` names them. */
const PIPELINE_STEPS: ReadonlySet<string> = new Set([
  'flag',
  'geo',
  'mode',
  'plan',
  'role',
  'quota',
]);

/**
 * Whether a match control's refusal is the entitlement pipeline (draw the upgrade
 * notice) rather than the match's own decision table (`already_moved`,
 * `limit_reached`, `not_expired`… — the control simply does not apply).
 */
export function isPipelineStep(reason: string | undefined): boolean {
  return reason !== undefined && PIPELINE_STEPS.has(reason);
}
