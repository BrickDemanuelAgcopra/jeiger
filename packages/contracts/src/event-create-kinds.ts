/**
 * The four Create Event entries as one catalogue — TASK-263 (`EVT-24`, PRD §12
 * q1486, owner 2026-12-04: "I want them be different and be recognisable as
 * they each have different purpose").
 *
 * Create Meetup Event, Set Up a Date, Host a Party and Get a Friendly Game
 * Going are four things a person makes, but only two event kinds: a party and a
 * game are `meetup` events with an occasion (`event_occasions`, TASK-251). Every
 * surface that names what was made — the edit page, the event page, the phone —
 * asks {@link createKindOf} rather than reading `type` alone, so a party is
 * never labelled a plain Meetup again.
 *
 * Only the kind and its icon live here; the colour and the words are each
 * surface's own (the web's Badge tones, the phone's, two languages).
 */

import { z } from 'zod';

import type { EventOccasion } from './event-occasions.js';

export const CREATE_KINDS = ['meetup', 'date', 'party', 'game'] as const;
export const CreateKindSchema = z.enum(CREATE_KINDS);
export type CreateKind = z.infer<typeof CreateKindSchema>;

/** Each kind's icon — the same names the card menu draws (`create-event-menu.tsx`). */
export const CREATE_KIND_ICONS = {
  meetup: 'users',
  date: 'calendar-heart',
  party: 'party-popper',
  game: 'trophy',
} as const satisfies Record<CreateKind, string>;

/**
 * What a person made, from the event's kind and its occasion. `null` for the
 * kinds the card menu never makes (a standard event, a fundraiser, …), which
 * keep their own label.
 */
export function createKindOf(
  type: string,
  occasion: EventOccasion | null | undefined,
): CreateKind | null {
  if (type === 'date') return 'date';
  if (type !== 'meetup') return null;
  return occasion ?? 'meetup';
}
