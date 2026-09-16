/**
 * P54's two additions to the venue side: the read-only routing panel and the
 * event title a bookings calendar is drawn from (`RST-4`, `INB-1`, feature map
 * §24).
 *
 * ## What is actually being defended
 *
 * The routing panel's whole value is that it says what is **in force**. A panel
 * that hard-coded "requests arrive when the event is confirmed" would keep
 * saying that the day an administrator turns `venue.request_on_send` on, and a
 * venue would go on believing it had until confirmation to prepare. So the
 * tests below check that every figure moves when its source moves — the trigger
 * with the config row, the holder counts with the grants, the venue line with
 * the listing — rather than that the panel renders.
 *
 * The holder counts are resolved the way `BusinessInboxService.teamOf` resolves
 * them: every assignment at the scope, then `can()` on each. Counting role rows
 * would be counting a different thing the day the catalogue changes.
 */

import { describe, expect, it } from 'vitest';

import {
  BAKERY,
  EVENT,
  MANAGER,
  ORGANIZER,
  OTHER_EVENT,
  VENUE,
  bookingRow,
  facts,
  harness,
} from './support/restaurant-fakes.js';

const THREAD = 'permission.inbox.manage';
const DECIDE = 'permission.reservation.manage';

describe('the routing panel', () => {
  it('reads its trigger from the config row, not from a constant', async () => {
    const off = harness({ requestOnSend: false });
    expect((await off.service.routingFor(VENUE)).requestTrigger).toBe('confirmed');

    const on = harness({ requestOnSend: true });
    expect((await on.service.routingFor(VENUE)).requestTrigger).toBe('sent');
  });

  it('names the config key’s two landings and nothing else', async () => {
    const { service } = harness();
    const routing = await service.routingFor(VENUE);

    expect(routing.subjects).toEqual([
      { subjectType: 'venue_booking', decidable: true },
      // PRD §12 q230: nothing in the documents lets a shop refuse to be a theme.
      { subjectType: 'theme_notice', decidable: false },
    ]);
  });

  it('names the two permissions, which are deliberately different (PRD §12 q231)', async () => {
    const { service } = harness();
    const routing = await service.routingFor(VENUE);

    expect(routing.threadPermission).toBe(THREAD);
    expect(routing.decisionPermission).toBe(DECIDE);
    expect(routing.threadPermission).not.toBe(routing.decisionPermission);
  });

  it('counts the holders of each permission at this business', async () => {
    const { service } = harness({
      assignments: [{ userId: MANAGER }, { userId: ORGANIZER }],
      grants: {
        // A Manager does both; a Restaurant Host answers and is not on the thread.
        [MANAGER]: [THREAD, DECIDE],
        [ORGANIZER]: [DECIDE],
      },
    });

    const routing = await service.routingFor(VENUE);
    expect(routing.threadHolders).toBe(1);
    expect(routing.decisionHolders).toBe(2);
  });

  it('counts an account once however many roles it holds here', async () => {
    const { service } = harness({
      assignments: [{ userId: MANAGER }, { userId: MANAGER }],
      grants: { [MANAGER]: [THREAD, DECIDE] },
    });

    const routing = await service.routingFor(VENUE);
    expect(routing.threadHolders).toBe(1);
    expect(routing.decisionHolders).toBe(1);
  });

  it('reports nobody when a business has a team that holds neither permission', async () => {
    const { service } = harness({
      assignments: [{ userId: MANAGER }],
      grants: { [MANAGER]: ['permission.billing.manage'] },
    });

    const routing = await service.routingFor(VENUE);
    expect(routing.threadHolders).toBe(0);
    expect(routing.decisionHolders).toBe(0);
  });

  it('asks RbacService at this business’s scope, not platform-wide', async () => {
    const { service, rbac } = harness({
      assignments: [{ userId: MANAGER }],
      grants: { [MANAGER]: [THREAD, DECIDE] },
    });

    await service.routingFor(VENUE);

    expect(rbac.assignmentsAt).toHaveBeenCalledWith(VENUE);
    for (const call of rbac.can.mock.calls) expect(call[2]).toBe(VENUE);
  });

  it('reports the listing’s own venue block', async () => {
    const { service } = harness();
    expect(await service.routingFor(VENUE)).toMatchObject({
      venueCapable: true,
      capacity: 40,
    });
  });

  it('reports a listing that is not a bookable venue, with no capacity', async () => {
    const { service } = harness();
    expect(await service.routingFor(BAKERY)).toMatchObject({
      venueCapable: false,
      capacity: null,
    });
  });

  it('reports a listing that does not exist as not capable rather than throwing', async () => {
    const { service } = harness();
    const routing = await service.routingFor('dddddddd-0000-4000-8000-00000000dfff');
    expect(routing.venueCapable).toBe(false);
    expect(routing.capacity).toBeNull();
  });
});

describe('the event title on a booking read', () => {
  it('comes from EVENT_BOOKINGS, in one call for the whole page', async () => {
    const { service, store, facts: eventFacts } = harness();
    eventFacts.set(OTHER_EVENT, facts({ eventId: OTHER_EVENT, title: 'Book club' }));
    store.seed(bookingRow({ eventId: EVENT }));
    store.seed(bookingRow({ eventId: OTHER_EVENT }));

    const page = await service.list({ businessId: VENUE }, { limit: 25, offset: 0 });

    expect(page.items.map((item) => item.eventTitle).toSorted()).toEqual([
      'Book club',
      'Cocktail night',
    ]);
  });

  it('is null for an event the port does not know, and the booking is still returned', async () => {
    const { service, store } = harness();
    const orphan = store.seed(bookingRow({ eventId: OTHER_EVENT }));

    const page = await service.list({ businessId: VENUE }, { limit: 25, offset: 0 });

    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.row.id).toBe(orphan.id);
    expect(page.items[0]?.eventTitle).toBeNull();
  });

  /**
   * A calendar that lost its rows because the event module was slow would be
   * worse than one with a missing label, so the failure is absorbed.
   */
  it('keeps the rows when the port throws, with no titles', async () => {
    const { service, store } = harness();
    store.seed(bookingRow());
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- reaching into the seam on purpose
    (service as any).events.titlesFor = async () => {
      throw new Error('event module unavailable');
    };

    const page = await service.list({ businessId: VENUE }, { limit: 25, offset: 0 });

    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.eventTitle).toBeNull();
  });

  it('is on the single read too', async () => {
    const { service, store } = harness();
    const row = store.seed(bookingRow());
    expect(await service.forBusiness(VENUE, row.id)).toMatchObject({
      eventTitle: 'Cocktail night',
    });
  });

  it('is on the organizer’s read, taken from the facts it already has', async () => {
    const { service, store } = harness();
    store.seed(bookingRow());
    expect(await service.forOrganizer(EVENT, ORGANIZER)).toMatchObject({
      eventTitle: 'Cocktail night',
    });
  });

  it('is on a decision’s response, through withTitle', async () => {
    const { service, store } = harness();
    const row = store.seed(bookingRow());
    const decided = await service.decide(VENUE, row.id, 'decline', {}, MANAGER);
    expect(await service.withTitle(decided)).toMatchObject({ eventTitle: 'Cocktail night' });
  });
});
