/**
 * TASK-263 (`EVT-24`, PRD §12 q1486): what the phone calls each of the four
 * Create Event entries once it is made — the web's `events.kind.*` words.
 */

import { createKindOf, type CreateKind, type EventOccasion } from '@jeiger/contracts';

export const CREATE_KIND_LABELS = {
  meetup: 'Meetup',
  date: 'Date Event',
  party: 'Party',
  game: 'Friendly game',
} as const satisfies Record<CreateKind, string>;

/** The screen header's subtitle: the kind made, or the event kind's own name. */
export function eventKindLabel(
  type: string,
  occasion: EventOccasion | null | undefined,
  official = false,
): string {
  if (official) return 'Official event';
  const kind = createKindOf(type, occasion);
  return kind === null ? 'Event' : CREATE_KIND_LABELS[kind];
}
