/**
 * Snooze Mode and Incognito Mode (`DATE-7`; feature map §15 "Snooze Mode
 * (24h/72h/1wk/indefinite, keep chats, Away status)", "Incognito Mode
 * (premium)"; P71 · TASK-071, ADR-079).
 *
 * Both are one row per dater (`dating_visibility`) that the dating module owns
 * and every surface asks through it. The rules are here, pure:
 *
 * - **Snooze** hides the person from everybody's candidates and Discover,
 *   pauses their running match timers, keeps their chats writable, and shows
 *   their matches an Away status. A timed snooze lapses by itself at
 *   `snoozedUntil`; `null` is indefinite. The durations offered are
 *   `snooze.durations` (hours, `null` = indefinite) and nothing else is
 *   accepted, so the catalogue is the rule rather than a suggestion.
 * - **Incognito** shows the person only to people they have liked
 *   (`dating.incognito`, a plan grant). It is decided per viewer, at read
 *   time, because the candidate index cannot say "visible to these viewers".
 */

import { z } from 'zod';
import { IsoDateTimeSchema } from './primitives.js';
import { TaxonomyKeySchema } from './taxonomy.js';

/** `PUT /me/dating/snooze`. */
export const SnoozeInputSchema = z
  .object({
    /** One of `snooze.durations`; `null` is indefinite. */
    durationHours: z
      .int()
      .positive()
      .max(24 * 366)
      .nullable(),
    /** A `snooze_statuses` catalogue key shown to matches, or none. */
    statusKey: TaxonomyKeySchema.optional(),
  })
  .strict();
export type SnoozeInput = z.infer<typeof SnoozeInputSchema>;

/** `GET /me/dating/visibility` — the dater's own view of both modes. */
export const DatingVisibilitySchema = z
  .object({
    snooze: z
      .object({
        since: IsoDateTimeSchema,
        /** `null`: indefinite. */
        until: IsoDateTimeSchema.nullable(),
        statusKey: z.string().max(80).nullable(),
      })
      .strict()
      .nullable(),
    incognito: z.boolean(),
    /** `snooze.durations`, for the picker. `null` is indefinite. */
    durations: z.array(z.int().positive().nullable()),
  })
  .strict();
export type DatingVisibility = z.infer<typeof DatingVisibilitySchema>;

/** The stored facts the rules read. */
export interface SnoozeState {
  readonly snoozedAt: Date | null;
  readonly snoozeUntil: Date | null;
}

/**
 * Whether a snooze is in force at `now`. A timed snooze ends at its instant
 * exactly (half-open); a row with no `snoozedAt` is not snoozed.
 */
export function snoozeActive(state: SnoozeState, now: Date): boolean {
  if (state.snoozedAt === null) return false;
  return state.snoozeUntil === null || now.getTime() < state.snoozeUntil.getTime();
}

/** When a snooze started at `start` for `hours` ends; `null` hours is indefinite. */
export function snoozeEndsAt(start: Date, hours: number | null): Date | null {
  return hours === null ? null : new Date(start.getTime() + hours * 3_600_000);
}

/** Whether `hours` is one of the offered durations (`null` matches indefinite). */
export function isOfferedSnoozeDuration(
  hours: number | null,
  offered: readonly (number | null)[],
): boolean {
  return offered.includes(hours);
}

/**
 * Whether a candidate may appear to a viewer, by these two modes alone.
 * Snoozed: never. Incognito: only when the candidate has liked the viewer.
 */
export function visibleToViewer(
  candidate: { readonly snoozed: boolean; readonly incognito: boolean },
  candidateLikedViewer: boolean,
): boolean {
  if (candidate.snoozed) return false;
  return !candidate.incognito || candidateLikedViewer;
}
