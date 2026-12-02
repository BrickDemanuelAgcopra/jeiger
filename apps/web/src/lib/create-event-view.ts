/**
 * Create Event for everyone (owner, 2026-10-26, PRD §12 q1254, TASK-200).
 *
 * Every visitor sees Create Event ▸ Create Meetup Event / Set Up a Date on every
 * product card and on the product page. What `can()` refuses is still refused;
 * what changes is how a refusal is drawn:
 *
 * - **signed out** — both children are `upgrade`, unmarked, and a press goes to
 *   sign-in with `next` = the product's page carrying `?create=`, so signing in
 *   comes back to that product's create flow ({@link createResumeHref});
 * - **`plan` / `quota`** — drawn, marked Upgrade, as before (TASK-127);
 * - **`flag` / `geo` / `mode` / `role`** — drawn disabled with a sentence
 *   ({@link createEventReasons}), the unpayable Gift this pattern (q1302).
 *
 * Pure, so the feed, the product page and their unit tests share it.
 */

import { EventOccasionSchema, type EventOccasion, type HiddenReason } from '@jeiger/contracts';
import type { CreateEventAction } from '@jeiger/ui';

/** The `feed.createUnavailable.*` message each refusal reads. */
export type CreateUnavailableKey = 'flag' | 'geo' | 'role' | 'meetupMode' | 'dateMode';

/** `mode` is Date Mode for a date; for a Meetup it is whichever mode refused it. */
export function createUnavailableKey(
  action: CreateEventAction,
  reason: HiddenReason,
): CreateUnavailableKey {
  if (reason === 'mode') return action === 'create-date-event' ? 'dateMode' : 'meetupMode';
  return reason;
}

/** Each refused child's sentence, in the caller's language. */
export function createEventReasons(
  denials: Partial<Record<CreateEventAction, HiddenReason>>,
  say: (key: CreateUnavailableKey) => string,
): Partial<Record<CreateEventAction, string>> {
  const reasons: Partial<Record<CreateEventAction, string>> = {};
  for (const [action, reason] of Object.entries(denials) as [CreateEventAction, HiddenReason][]) {
    reasons[action] = say(createUnavailableKey(action, reason));
  }
  return reasons;
}

/** The product page's query parameter that resumes a create flow after sign-in. */
export const CREATE_PARAM = 'create';

const RESUME_VALUES = {
  'create-meetup-event': 'meetup',
  'create-date-event': 'date',
} as const satisfies Record<CreateEventAction, string>;

/** Where a signed-out press on a child comes back to: its product's page, resuming. */
export function createResumeHref(productId: string, action: CreateEventAction): string {
  return `/products/${encodeURIComponent(productId)}?${CREATE_PARAM}=${RESUME_VALUES[action]}`;
}

/** `/login?next=` that resume. */
export function createSignInHref(productId: string, action: CreateEventAction): string {
  return `/login?next=${encodeURIComponent(createResumeHref(productId, action))}`;
}

/** `?create=` → the child it resumes, or `undefined` for anything else. */
export function resumeOf(value: unknown): CreateEventAction | undefined {
  for (const [action, param] of Object.entries(RESUME_VALUES) as [CreateEventAction, string][]) {
    if (value === param) return action;
  }
  return undefined;
}

/**
 * TASK-251b (q1479): Host a Party / Get a Friendly Game Going resume the same
 * way, as `?create=party` / `?create=game` on the product's page.
 */
export function occasionResumeHref(productId: string, occasion: EventOccasion): string {
  return `/products/${encodeURIComponent(productId)}?${CREATE_PARAM}=${occasion}`;
}

/** `/login?next=` that resume. */
export function occasionSignInHref(productId: string, occasion: EventOccasion): string {
  return `/login?next=${encodeURIComponent(occasionResumeHref(productId, occasion))}`;
}

/** `?create=` → the occasion it resumes, or `undefined`. */
export function occasionResumeOf(value: unknown): EventOccasion | undefined {
  const parsed = EventOccasionSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
