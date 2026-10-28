/**
 * TASK-211 · `RPS-5` (PRD §12 q1335 D1, q1338; PDD §9.1, §9.2): the loser
 * confirms before anybody pays.
 *
 * A decided game no longer confirms the event. It binds the proposed shares
 * (loser 100 / winner 0) and asks **the loser**, organizer or invitee, whether
 * they will pay. Yes confirms the event (the existing `rps_resolved`), and
 * settlement charges as before. No keeps the date open: the loser picks another
 * split — at least half theirs — and **the winner** confirms it; the winner's
 * No hands the choice back. The loser may instead cancel the date. The outage
 * fallback asks both people about a 50/50 split and confirms when both say yes.
 * Nobody answering lets the event expire under `event.invite_expiry_hours`,
 * re-armed from the result. Nothing is charged without a Yes.
 *
 * Every question is one `rps_payment_confirmations` row: who was asked, the
 * loser's share it asks about, and the answer. The server derives everything a
 * screen shows from those rows; a client never names the payer.
 */

import { z } from 'zod';

/** Why somebody was asked: the result (the loser), a split (the winner), the fallback (both). */
export const RPS_PAYMENT_QUESTION_KINDS = ['result', 'split', 'fallback'] as const;
export type RpsPaymentQuestionKind = (typeof RPS_PAYMENT_QUESTION_KINDS)[number];

/** `cancel` is the loser's "Cancel the date"; the row records it like any answer. */
export const RPS_PAYMENT_ANSWERS = ['yes', 'no', 'cancel'] as const;
export type RpsPaymentAnswer = (typeof RPS_PAYMENT_ANSWERS)[number];

/** The loser's share never drops below half (owner, 2026-10-28: 100/0 … 50/50). */
export const RPS_MIN_LOSER_PERCENT = 50;

/**
 * The splits a loser may pick: `costshare.pct_steps` from 50 up, highest
 * first, so the config key stays the one source of the steps (no new key).
 */
export function rpsLoserSplitSteps(pctSteps: readonly number[]): number[] {
  return [...new Set(pctSteps)]
    .filter((pct) => Number.isInteger(pct) && pct >= RPS_MIN_LOSER_PERCENT && pct <= 100)
    .toSorted((a, b) => b - a);
}

/**
 * Where the caller stands, which is all a pop-up needs:
 *
 * - `asked` — a question waits for the caller (`kind` says which);
 * - `choosing` — the caller lost, said No (or the winner declined their
 *   split), and picks a split or cancels;
 * - `waiting` — the other person is answering or choosing;
 * - `none` — nothing is open: no game result, or the event has moved on.
 */
export const RPS_PAYMENT_STAGES = ['none', 'asked', 'choosing', 'waiting'] as const;
export type RpsPaymentStage = (typeof RPS_PAYMENT_STAGES)[number];

export const rpsPaymentViewSchema = z
  .object({
    eventId: z.uuid(),
    stage: z.enum(RPS_PAYMENT_STAGES),
    /** What the caller is asked about; `null` unless `stage` is `asked`. */
    kind: z.enum(RPS_PAYMENT_QUESTION_KINDS).nullable(),
    /** Whether the caller lost; `null` after a fallback, where nobody did. */
    lost: z.boolean().nullable(),
    /** The loser's share under discussion; 50 for the fallback. */
    loserPct: z.int().min(0).max(100).nullable(),
    /** The splits the caller may pick; empty unless `stage` is `choosing`. */
    splitSteps: z.array(z.int().min(RPS_MIN_LOSER_PERCENT).max(100)),
    /** Whether "Cancel the date" is offered: the loser, while a result or a choice is theirs. */
    canCancel: z.boolean(),
    /** When an unanswered question lets the event expire (ISO), if one is set. */
    expiresAt: z.iso.datetime().nullable(),
  })
  .strict();
export type RpsPaymentView = z.infer<typeof rpsPaymentViewSchema>;

export const rpsPaymentConfirmRequestSchema = z.object({ pay: z.boolean() }).strict();
export type RpsPaymentConfirmRequest = z.infer<typeof rpsPaymentConfirmRequestSchema>;

export const rpsPaymentSplitRequestSchema = z
  .object({ loserPct: z.int().min(RPS_MIN_LOSER_PERCENT).max(100) })
  .strict();
export type RpsPaymentSplitRequest = z.infer<typeof rpsPaymentSplitRequestSchema>;
