/**
 * The dating funnel's vocabulary (P75 · `ANA-1`, feature map §34 "Dating
 * funnels": "likes, matches, chats, calls, Notes, SuperSwipes, Spotlights,
 * verification rates, feature adoption, A/B results").
 *
 * One closed list, because each step is a Prometheus label value on
 * `jeiger.dating.funnel{step}` and an `analytics_events.event_type`
 * (`dating_funnel.<step>`) — the same two-writes shape as the Event funnel
 * (`EVENT_FUNNEL_STEPS`, P47).
 *
 * **Only steps whose code exists.** Calls (`SOC-3`) and A/B results (P89) have
 * no producer yet, so they have no step: a label nothing increments is a panel
 * that reads "nobody is calling" rather than "calls do not exist". Spotlights
 * are an activation, not a step between two people, and stay out until P89
 * designs adoption rollups. "Chats" is `first_move` — the first message of a
 * match, which is the moment a match becomes a conversation.
 *
 * The mapping from what the dating and verification services already announce
 * to a step is written here as pure functions so the recorder cannot spell a
 * step the list does not hold, and a test can sweep every input.
 */

import type { SwipeLogKind } from './dating.js';
import type { PersonVerificationKind } from './verification.js';

export const DATING_FUNNEL_STEPS = [
  'liked',
  'passed',
  'backtracked',
  'superswiped',
  'note_sent',
  'matched',
  'first_move',
  'match_extended',
  'match_expired',
  'rematched',
  'unmatched',
  'photo_verification_started',
  'photo_verification_approved',
  'photo_verification_rejected',
  'id_verification_started',
  'id_verification_approved',
  'id_verification_rejected',
] as const;
export type DatingFunnelStep = (typeof DATING_FUNNEL_STEPS)[number];

/** The analytics event type prefix: `dating_funnel.<step>`. */
export const DATING_FUNNEL_ANALYTICS_PREFIX = 'dating_funnel.';

/**
 * The steps one committed swipe counts.
 *
 * A SuperSwipe or a Note **is a like** — it writes the like relation, and P68
 * publishes it with `action: 'like'` and the signal beside it — so it counts
 * as `liked` *and* as its signal. That keeps "likes → matches" honest: a
 * match made by a SuperSwipe has a like in the denominator.
 */
export function datingFunnelStepsOfSwipe(swipe: {
  readonly action: SwipeLogKind;
  readonly signal?: 'superswipe' | 'note' | undefined;
}): readonly DatingFunnelStep[] {
  const steps: DatingFunnelStep[] = [];
  switch (swipe.action) {
    case 'like':
      steps.push('liked');
      break;
    case 'pass':
      steps.push('passed');
      break;
    case 'backtrack':
      steps.push('backtracked');
      break;
    case 'superswipe':
      steps.push('liked', 'superswiped');
      break;
    case 'note':
      steps.push('liked', 'note_sent');
      break;
  }
  if (swipe.action === 'like' && swipe.signal === 'superswipe') steps.push('superswiped');
  if (swipe.action === 'like' && swipe.signal === 'note') steps.push('note_sent');
  return steps;
}

/** What `match.updated` says happened (P67), restated so contracts need not import the API. */
export type DatingMatchChange =
  'first_move' | 'extended' | 'expired' | 'rematched' | 'unmatched' | 'paused' | 'resumed';

/**
 * The step a match change counts, or `null`.
 *
 * `paused` and `resumed` are Date Mode or Snooze moving a window (P67, P71) —
 * a person's mode, not a step two people took — so they count nothing.
 */
export function datingFunnelStepOfMatchChange(change: DatingMatchChange): DatingFunnelStep | null {
  switch (change) {
    case 'first_move':
      return 'first_move';
    case 'extended':
      return 'match_extended';
    case 'expired':
      return 'match_expired';
    case 'rematched':
      return 'rematched';
    case 'unmatched':
      return 'unmatched';
    case 'paused':
    case 'resumed':
      return null;
  }
}

/** A verification attempt's step: started, or decided one way or the other. */
export function datingFunnelStepOfVerification(
  kind: PersonVerificationKind,
  outcome: 'started' | 'approved' | 'rejected',
): DatingFunnelStep {
  return `${kind}_verification_${outcome}`;
}
