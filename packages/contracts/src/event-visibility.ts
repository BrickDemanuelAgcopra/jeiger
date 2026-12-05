/**
 * Event visibility — TASK-258b (`EVT-24`, `EVT-1`; PRD §12 q1486, owner
 * 2026-12-04: "build them now").
 *
 * - **public** — listed: search, discovery, a group's events, the public API.
 * - **unlisted** — left out of every list, open to anybody holding the link.
 * - **private** — left out of every list, and the event itself is a 404 to
 *   anybody but its hosts, its participants and the guests on its list.
 *
 * Stored in `event_visibility` beside the event; **no row reads as public**, so
 * every event made before this, and the release before it, are unchanged.
 */

import { z } from 'zod';

import type { CreateKind } from './event-create-kinds.js';

export const EVENT_VISIBILITIES = ['public', 'unlisted', 'private'] as const;
export const EventVisibilitySchema = z.enum(EVENT_VISIBILITIES);
export type EventVisibility = z.infer<typeof EventVisibilitySchema>;

/** `PUT /events/:eventId/visibility`. */
export const EventVisibilityWriteSchema = z.object({ visibility: EventVisibilitySchema }).strict();
export type EventVisibilityWrite = z.infer<typeof EventVisibilityWriteSchema>;

/** `GET /events/:eventId/visibility`. */
export const EventVisibilityViewSchema = z.object({ visibility: EventVisibilitySchema }).strict();
export type EventVisibilityView = z.infer<typeof EventVisibilityViewSchema>;

/**
 * What each Create Event entry starts as (q1486): a Meetup and a game are
 * found by strangers, a party and a date are for the people invited.
 */
export const DEFAULT_VISIBILITY = {
  meetup: 'public',
  game: 'public',
  party: 'private',
  date: 'private',
} as const satisfies Record<CreateKind, EventVisibility>;

/** Is this event shown in lists (search, a group's events, the public API)? */
export function listedVisibility(visibility: EventVisibility | null | undefined): boolean {
  return visibility === undefined || visibility === null || visibility === 'public';
}
