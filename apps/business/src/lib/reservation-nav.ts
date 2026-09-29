/**
 * The Reservations section's own pages (P81b · `RST-1`; feature map §22 rows
 * 1, 2 and 4).
 *
 * ## Why a second catalogue rather than five more sidebar nodes
 *
 * Everything here asks the same permission — `permission.reservation.manage`,
 * the key whose `gates` hold `reservations` and `kiosk` — and one person works
 * all of it in one shift: a host takes a booking by phone, notices the line has
 * grown, notifies the next party and goes back to the book. Five sidebar
 * entries would put that one job in five places, and would say by their
 * arrangement that the waitlist is as far from the book as Billing is.
 *
 * So `lib/nav.ts` keeps one node and this is what sits under it. It is a
 * catalogue for the same reason the sidebar is one: the page, the link row and
 * the test all read it, so a page that exists with no way to reach it, or a
 * link to a page nobody built, is a test failure rather than a discovery.
 *
 * ## It gates nothing
 *
 * Every page below re-asks the membership and every Server Action re-reads it,
 * and the API re-asks `RbacService.can` on the call after that. A tab is
 * presentation; there is deliberately no `permission` field here, because a
 * second permission on a sub-page would be a permission the section's own node
 * does not name — which is the mistake P55 recorded about nav keys that are not
 * what their routes ask.
 */

/** The section's root segment under `/b/:businessId/`. */
export const RESERVATIONS_SEGMENT = 'reservations';

export interface ReservationTab {
  /**
   * The path under `reservations/`. Empty is the book itself, which is the
   * section's landing page because it is what a restaurant opens the dashboard
   * to look at.
   */
  readonly segment: string;
  /** The `messages/` key its label is read from. */
  readonly messageKey: string;
}

/**
 * In the order a restaurant works through them: the book first, then the line
 * beside it, then the things that are set once and rarely touched.
 */
export const RESERVATION_TABS: readonly ReservationTab[] = [
  { segment: '', messageKey: 'reservations.tabs.book' },
  { segment: 'waitlist', messageKey: 'reservations.tabs.waitlist' },
  /*
   * P97c · `RST-2`. The Guest Manager's floor (feature map §22 row 3, "Full FOH
   * console"), beside the book and the line because it is the third thing the
   * same host works in the same shift: seat who the book and the line hand
   * them, clear, move a course along. Its setup — floor plans, sections,
   * tables — is the `floor-plans` tab below, among the things set once.
   * Both ask `permission.reservation.manage`, like everything here.
   */
  { segment: 'floor', messageKey: 'reservations.tabs.floor' },
  /*
   * P97d · `RST-2`. The rest of the same shift's work (feature map §22 row 3):
   * the to-go pickups on the host stand, the texts on a booking's, a party's or
   * an order's number, the guestbook of everybody the book has seen, and the
   * book by month with one day's report. All ask
   * `permission.reservation.manage`; the add-on decides on each write.
   */
  { segment: 'to-go', messageKey: 'reservations.tabs.toGo' },
  { segment: 'texts', messageKey: 'reservations.tabs.texts' },
  { segment: 'guests', messageKey: 'reservations.tabs.guests' },
  { segment: 'calendar', messageKey: 'reservations.tabs.calendar' },
  /*
   * P85f · `REV-3`. The guest experience survey's dashboard, here rather than
   * as a sidebar node of its own for the reason this catalogue exists: it asks
   * `permission.reservation.manage`, it is about the visits in the book beside
   * it, and one person works all of it in one shift. It is **read-only** —
   * §16 row 8's Business column is "View dashboard" and nothing else.
   */
  { segment: 'surveys', messageKey: 'reservations.tabs.surveys' },
  { segment: 'settings', messageKey: 'reservations.tabs.settings' },
  { segment: 'shifts', messageKey: 'reservations.tabs.shifts' },
  { segment: 'areas', messageKey: 'reservations.tabs.areas' },
  { segment: 'floor-plans', messageKey: 'reservations.tabs.floorPlans' },
  { segment: 'links', messageKey: 'reservations.tabs.links' },
  { segment: 'kiosks', messageKey: 'reservations.tabs.kiosks' },
];

/** The dashboard path of one tab. */
export function reservationTabPath(businessId: string, segment: string): string {
  const suffix = segment.length === 0 ? '' : `/${segment}`;
  return `/b/${encodeURIComponent(businessId)}/${RESERVATIONS_SEGMENT}${suffix}`;
}

/** Whether a segment is one this section serves — what the test sweeps the routes against. */
export function isReservationTab(segment: string): boolean {
  return RESERVATION_TABS.some((tab) => tab.segment === segment);
}
