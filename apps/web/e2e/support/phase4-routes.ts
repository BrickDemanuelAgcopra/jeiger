/**
 * Every page Phase 4 added to `apps/web` (TASK-094j, the Phase-4 consumer
 * gate), and how the gate's axe sweep reaches each one.
 *
 * The list is the 55 `page.tsx` files added between the Phase-3 gate
 * (`7b199c0`, TASK-075) and TASK-094i — `git diff --diff-filter=A` over
 * `apps/web/src/app` — and `test/unit/phase4-routes.test.ts` holds it to the
 * file system, so a page that moves or disappears fails a unit test rather
 * than quietly dropping out of the sweep.
 *
 * `state` says what the sweep actually looked at, because an axe pass over a
 * "not found" sentence is not an axe pass over the feature:
 *
 * - `content` — the page drawing real rows the gate's journey or its fixtures
 *   wrote (a booking, a place in line, a thread, the viewer's own draft event);
 * - `empty` — a real list or form for a real subject, with nothing in it yet;
 * - `absent` — an id or token that does not exist, which draws the page's own
 *   refusal sentence (the state somebody with a dead link sees). Each of these
 *   has a feature spec that sweeps its content state; the gate records which.
 *
 * Pure data and one function, so the unit test can import it.
 */

export type Phase4Viewer = 'visitor' | 'member';
export type Phase4State = 'content' | 'empty' | 'absent';

/** What the journey and the fixtures made, for the paths below. */
export interface Phase4World {
  /** `seedListing`: a published listing with one product. */
  readonly listingSlug: string;
  readonly listingId: string;
  readonly productId: string;
  /** `openRestaurant`: a listing that takes bookings and runs a line. */
  readonly restaurantSlug: string;
  /** The journey's booking and place in line. */
  readonly reservationId: string;
  readonly partyId: string;
  /** The journey's Date Event, which the member organises. */
  readonly eventId: string;
  /** The journey's Talk thread. */
  readonly threadId: string;
}

export interface Phase4Route {
  /** The page file, relative to `apps/web/src/app`. */
  readonly file: string;
  readonly path: (world: Phase4World) => string;
  readonly viewer: Phase4Viewer;
  readonly state: Phase4State;
  /** For an `absent` or `empty` route: which spec sweeps its content state. */
  readonly contentSweptBy?: string;
  /**
   * A page that only redirects: where the browser ends up. WebKit can be handed
   * Next's streamed meta-refresh stub (no title) first, so the gate waits until
   * it lands and checks the page a person actually sees (CI 41219576767).
   */
  readonly landsOn?: RegExp;
}

/** An id no row has. */
export const NO_ID = '94a94a94-0000-4000-8000-000000000000';

export const PHASE4_ROUTES: readonly Phase4Route[] = [
  {
    file: '(consumer)/appointments/page.tsx',
    path: () => '/appointments',
    viewer: 'member',
    state: 'empty',
    contentSweptBy: 'services.spec.ts',
  },
  {
    file: '(consumer)/appointments/[appointmentId]/page.tsx',
    path: () => `/appointments/${NO_ID}`,
    viewer: 'member',
    state: 'absent',
    contentSweptBy: 'services.spec.ts',
  },
  {
    file: '(consumer)/biz/[slug]/book/page.tsx',
    path: (w) => `/biz/${w.listingSlug}/book`,
    viewer: 'member',
    state: 'empty',
    contentSweptBy: 'services.spec.ts',
  },
  {
    file: '(consumer)/biz/[slug]/portfolio/page.tsx',
    path: (w) => `/biz/${w.listingSlug}/portfolio`,
    viewer: 'visitor',
    state: 'empty',
  },
  {
    file: '(consumer)/biz/[slug]/posts/page.tsx',
    path: (w) => `/biz/${w.listingSlug}/posts`,
    viewer: 'visitor',
    state: 'empty',
  },
  {
    file: '(consumer)/biz/[slug]/posts/[postId]/page.tsx',
    path: (w) => `/biz/${w.listingSlug}/posts/${NO_ID}`,
    viewer: 'visitor',
    state: 'absent',
  },
  {
    file: '(consumer)/biz/[slug]/qa/page.tsx',
    path: (w) => `/biz/${w.listingSlug}/qa`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/biz/[slug]/qa/[questionId]/page.tsx',
    path: (w) => `/biz/${w.listingSlug}/qa/${NO_ID}`,
    viewer: 'visitor',
    state: 'absent',
    contentSweptBy: 'qa.spec.ts',
  },
  {
    file: '(consumer)/biz/[slug]/quote/page.tsx',
    path: (w) => `/biz/${w.listingSlug}/quote`,
    viewer: 'member',
    state: 'empty',
    contentSweptBy: 'services.spec.ts',
  },
  {
    file: '(consumer)/biz/[slug]/reserve/page.tsx',
    path: (w) => `/biz/${w.restaurantSlug}/reserve`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/biz/[slug]/waitlist/page.tsx',
    path: (w) => `/biz/${w.restaurantSlug}/waitlist`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/book/[code]/page.tsx',
    path: () => '/book/NOSUCHCODE',
    viewer: 'visitor',
    state: 'absent',
  },
  {
    file: '(consumer)/broadcasts/[broadcastId]/page.tsx',
    path: () => `/broadcasts/${NO_ID}`,
    viewer: 'member',
    state: 'absent',
    contentSweptBy: 'broadcasts.spec.ts',
  },
  {
    file: '(consumer)/businesses/[businessId]/page.tsx',
    path: (w) => `/businesses/${w.listingId}`,
    viewer: 'visitor',
    state: 'content',
  },
  {
    file: '(consumer)/events/[eventId]/boost/page.tsx',
    path: (w) => `/events/${w.eventId}/boost`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/events/[eventId]/broadcasts/page.tsx',
    path: (w) => `/events/${w.eventId}/broadcasts`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/events/[eventId]/buy/page.tsx',
    path: (w) => `/events/${w.eventId}/buy`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/events/[eventId]/door/page.tsx',
    path: (w) => `/events/${w.eventId}/door`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/events/[eventId]/money/page.tsx',
    path: (w) => `/events/${w.eventId}/money`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/events/[eventId]/queue/page.tsx',
    path: (w) => `/events/${w.eventId}/queue`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/events/[eventId]/ticket/page.tsx',
    path: (w) => `/events/${w.eventId}/ticket`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/events/[eventId]/tickets/page.tsx',
    path: (w) => `/events/${w.eventId}/tickets`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/gifts/new/page.tsx',
    path: (w) => `/gifts/new?productId=${w.productId}`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/gifts/page.tsx',
    path: () => '/gifts',
    viewer: 'member',
    state: 'empty',
    landsOn: /\/gifts\/received$/u,
    contentSweptBy: 'gifts.spec.ts',
  },
  {
    file: '(consumer)/gifts/received/[giftId]/page.tsx',
    path: () => `/gifts/received/${NO_ID}`,
    viewer: 'member',
    state: 'absent',
    contentSweptBy: 'gifts.spec.ts',
  },
  {
    file: '(consumer)/gifts/received/page.tsx',
    path: () => '/gifts/received',
    viewer: 'member',
    state: 'empty',
    contentSweptBy: 'gifts.spec.ts',
  },
  {
    file: '(consumer)/gifts/sent/page.tsx',
    path: () => '/gifts/sent',
    viewer: 'member',
    state: 'empty',
    contentSweptBy: 'gifts.spec.ts',
  },
  {
    file: '(consumer)/legal/[kind]/page.tsx',
    path: () => '/legal/terms',
    viewer: 'visitor',
    state: 'empty',
    contentSweptBy: 'cms.spec.ts',
  },
  {
    file: '(consumer)/legal/[kind]/versions/[version]/page.tsx',
    path: () => '/legal/terms/versions/1',
    viewer: 'visitor',
    state: 'absent',
    contentSweptBy: 'cms.spec.ts',
  },
  {
    file: '(consumer)/p/[slug]/page.tsx',
    path: () => '/p/p94j-no-such-page',
    viewer: 'visitor',
    state: 'absent',
    contentSweptBy: 'cms.spec.ts',
  },
  {
    file: '(consumer)/pay/[chargeId]/page.tsx',
    path: () => `/pay/${NO_ID}`,
    viewer: 'visitor',
    state: 'absent',
    contentSweptBy: 'settlements.spec.ts',
  },
  {
    file: '(consumer)/pay/done/page.tsx',
    path: () => '/pay/done',
    viewer: 'visitor',
    state: 'content',
  },
  { file: '(consumer)/plans/page.tsx', path: () => '/plans', viewer: 'member', state: 'content' },
  {
    file: '(consumer)/products/[productId]/page.tsx',
    path: (w) => `/products/${w.productId}`,
    viewer: 'visitor',
    state: 'content',
  },
  {
    file: '(consumer)/projects/[projectId]/page.tsx',
    path: () => `/projects/${NO_ID}`,
    viewer: 'member',
    state: 'absent',
    contentSweptBy: 'services.spec.ts',
  },
  {
    file: '(consumer)/projects/new/page.tsx',
    path: () => '/projects/new',
    viewer: 'member',
    state: 'empty',
    contentSweptBy: 'services.spec.ts',
  },
  {
    file: '(consumer)/projects/page.tsx',
    path: () => '/projects',
    viewer: 'member',
    state: 'empty',
    contentSweptBy: 'services.spec.ts',
  },
  {
    file: '(consumer)/r/page.tsx',
    path: () => '/r',
    viewer: 'member',
    state: 'absent',
    contentSweptBy: 'p87e-surfaces.spec.ts',
  },
  {
    file: '(consumer)/reservations/[reservationId]/page.tsx',
    path: (w) => `/reservations/${w.reservationId}`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/reservations/page.tsx',
    path: () => '/reservations',
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/settings/recommendations/page.tsx',
    path: () => '/settings/recommendations',
    viewer: 'member',
    state: 'empty',
    contentSweptBy: 'p87e-surfaces.spec.ts',
  },
  {
    file: '(consumer)/settings/support/page.tsx',
    path: () => '/settings/support',
    viewer: 'member',
    state: 'empty',
    contentSweptBy: 'support-requests.spec.ts',
  },
  {
    file: '(consumer)/settings/verification/organizer/page.tsx',
    path: () => '/settings/verification/organizer',
    viewer: 'member',
    state: 'empty',
    contentSweptBy: 'wallet-and-organizer.spec.ts',
  },
  {
    file: '(consumer)/settings/wallet/page.tsx',
    path: () => '/settings/wallet',
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/settlements/[chargeId]/page.tsx',
    path: () => `/settlements/${NO_ID}`,
    viewer: 'member',
    state: 'absent',
    contentSweptBy: 'settlements.spec.ts',
  },
  {
    file: '(consumer)/settlements/page.tsx',
    path: () => '/settlements',
    viewer: 'member',
    state: 'empty',
    contentSweptBy: 'settlements.spec.ts',
  },
  {
    file: '(consumer)/survey/page.tsx',
    path: () => '/survey',
    viewer: 'visitor',
    state: 'absent',
    contentSweptBy: 'p85f-surfaces.spec.ts',
  },
  {
    file: '(consumer)/survey/thanks/page.tsx',
    path: () => '/survey/thanks',
    viewer: 'visitor',
    state: 'content',
  },
  {
    file: '(consumer)/talk/[threadId]/page.tsx',
    path: (w) => `/talk/${w.threadId}`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/talk/new/page.tsx',
    path: () => '/talk/new',
    viewer: 'member',
    state: 'content',
  },
  { file: '(consumer)/talk/page.tsx', path: () => '/talk', viewer: 'member', state: 'content' },
  {
    file: '(consumer)/tickets/[orderId]/page.tsx',
    path: () => `/tickets/${NO_ID}`,
    viewer: 'member',
    state: 'absent',
    contentSweptBy: 'rsvp-attendance.spec.ts',
  },
  {
    file: '(consumer)/tickets/page.tsx',
    path: () => '/tickets',
    viewer: 'member',
    state: 'empty',
    contentSweptBy: 'rsvp-attendance.spec.ts',
  },
  {
    file: '(consumer)/waitlist/[partyId]/page.tsx',
    path: (w) => `/waitlist/${w.partyId}`,
    viewer: 'member',
    state: 'content',
  },
  {
    file: '(consumer)/waitlist/status/page.tsx',
    path: () => '/waitlist/status',
    viewer: 'visitor',
    state: 'absent',
  },
];
