/**
 * How a dating screen *says* what the API decided (P72 · TASK-072, shared by
 * P73 · TASK-073).
 *
 * Born in `apps/web/src/lib/dating-view.ts` and moved here when the phone
 * needed the same answers: which first-move sentence a match gets, whether its
 * timer is the thing to count down, how many minutes are left, which wallet row
 * a credit comes from, and whether a refusal is the entitlement pipeline (draw
 * the upgrade notice) or the match's own table (the control simply does not
 * apply). A second copy of any of these could *decide differently* — the web
 * saying "Ben makes the first move" while the phone says "Either of you can
 * write" about one match — which is the bar for a rule living in contracts.
 *
 * Nothing here decides what the API decides: who may write first, whether a
 * chat is locked, whether Backtrack has something to undo all arrive on the
 * wire. No `Date.now()` either — the caller passes `now`, so a server-painted
 * countdown and a client tick agree.
 */

import type { DatingMatch } from './dating.js';
import { DENY_REASONS } from './entitlement.js';
import type { ConsumableKind, WalletView } from './wallet.js';

/**
 * The sentence key for a match's first-move state.
 *
 * Order matters: a match that ended says so; a move already made ends the
 * question, whoever made it; then a locked chat says why; then the rule.
 */
export const FIRST_MOVE_KEYS = [
  'made',
  'you',
  'them',
  'either',
  'bypass',
  'expired',
  'unmatched',
  'mode_off',
] as const;
export type FirstMoveKey = (typeof FIRST_MOVE_KEYS)[number];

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
 * reader's zone is theirs, and "23 h 12 min left" is true everywhere.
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

/**
 * Credits spendable now for one consumable: `null` when the wallet did not
 * answer, `Infinity` for an unlimited grant (the screen says "unlimited").
 */
export function creditsOf(view: WalletView | null, kind: ConsumableKind): number | null {
  if (view === null) return null;
  const row = view.kinds.find((entry) => entry.kind === kind);
  if (row === undefined) return 0;
  return row.allowance.unlimited ? Number.POSITIVE_INFINITY : row.available;
}

/** A quota refusal's `details.resetsAt`, when it is a usable instant. */
export function resetsAtOf(details: Record<string, unknown> | undefined): string | undefined {
  const value = details?.['resetsAt'];
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : undefined;
}

const PIPELINE_STEPS: ReadonlySet<string> = new Set(DENY_REASONS);

/**
 * Whether a refusal is PDD §6's `can()` pipeline (draw the upgrade notice)
 * rather than a dating rule's own reason (`already_moved`, `limit_reached`,
 * `not_expired`… — the control simply does not apply).
 */
export function isPipelineStep(reason: string | undefined): boolean {
  return reason !== undefined && PIPELINE_STEPS.has(reason);
}

/**
 * What a `mode` refusal requires besides the switch (PRD §12 q453, TASK-094j).
 *
 * `DENY_REASONS` is closed by PDD §6, so a dater whose region makes a photo
 * verification mandatory is refused at the pipeline's `mode` step — Date Mode
 * is off *here* — and until P94j both clients said "turn Date Mode on" to
 * somebody whose switch was already on. The refusal now carries
 * `details.requires` naming what is missing, and a client links to
 * `VERIFICATION_DEEP_LINK` instead of settings. Absent means the switch itself.
 */
export const DATE_MODE_REQUIREMENTS = ['photo_verification'] as const;
export type DateModeRequirement = (typeof DATE_MODE_REQUIREMENTS)[number];

/** `details.requires` of a refusal envelope, when it is one this catalogue names. */
export function dateModeRequirementOf(details: unknown): DateModeRequirement | undefined {
  if (details === null || typeof details !== 'object') return undefined;
  const requires = (details as { requires?: unknown }).requires;
  return (DATE_MODE_REQUIREMENTS as readonly unknown[]).includes(requires)
    ? (requires as DateModeRequirement)
    : undefined;
}

/**
 * The matches a product card's *Create Event ▸ Date Event* offers as the
 * invitee (PRD §12 q450, TASK-094j): the **active** ones, in the order the API
 * listed them.
 *
 * With `date_event.require_match` on (the default), an invitee added by
 * address is refused, so a card's Date Event could not reach an invitee at all
 * until the card sent `{ fromProductId, matchId }` together — the pairing P69's
 * draft route already accepted and no screen sent. Whether this particular
 * match may be dated is still the API's (`DateEventMatchRegistry`), asked at the
 * draft and again at the send; this only decides what to offer.
 */
export function dateInviteeMatches<M extends Pick<DatingMatch, 'status'>>(
  matches: readonly M[],
): M[] {
  return matches.filter((match) => match.status === 'active');
}
