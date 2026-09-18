/**
 * `EVENT_DATE_FACTS` — what Share Date needs to know about a Date Event
 * (P69 · `DATE-6`; PDD §10).
 *
 * `modules/dating` owns Share Date and may not read `events` or
 * `event_participants`. It is woken by `event.updated` and `event.cancelled`,
 * whose payloads carry ids and nothing else (`EventEvents`' rule), and it
 * renders a public page every time a link is opened — so it asks here.
 *
 * The `EVENT_BOOKINGS` shape, cut to the question: the slot, the place, the
 * two people, and whether it is confirmed. **Never a contact and never the
 * online link** — the first is the vault's, the second has its own decision
 * service (`EventOnlineAccess`), and a page anybody with a link can open is the
 * last place either belongs. `online` says only *that* the date is online.
 *
 * The venue is resolved here, through `VenueService.placeOf`, because the
 * event module already holds it; one port answers the page.
 */

import type { ShareDateFacts } from '@jeiger/contracts';

export interface EventDateFactsPort {
  /** The facts, or `undefined` for an id that names no event. */
  factsFor(eventId: string): Promise<ShareDateFacts | undefined>;
}

export const EVENT_DATE_FACTS = Symbol.for('jeiger:event:date-facts');
