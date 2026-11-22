/**
 * P44 acceptance · **inbox thread visible to business Manager, not Billing
 * Only** (`INB-1`: "venue and theme-product requests route here"; feature map
 * §38's business ladder).
 *
 * Proven twice over, because "visible" is two facts:
 *
 * 1. **Who is in the thread.** `BUSINESS_THREADS` builds the business side from
 *    `permission.inbox.manage` at the venue's scope. The RBAC fake here answers
 *    from `grantsAllow` over the *real* `rbac.ts` catalogue, so the Manager and
 *    Billing Only rows asserted on are the shipped matrix, not a stub's opinion.
 * 2. **Who may open it and act on it.** The real `RolesGuard`, reading the real
 *    decorators off `BusinessInboxController` and `VenueBookingsController`, is
 *    asked for each role at the venue's scope.
 */

import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { grantsAllow, type PermissionKey, type RoleGrant } from '@jeiger/contracts';

import { RolesGuard } from '../../../src/modules/config/rbac/roles.guard.js';
import type { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import { REQUIRES_KEY } from '../../../src/modules/entitlement/can/requires.guard.js';
import { VenueBookingsController } from '../../../src/modules/restaurant/venue-bookings.controller.js';
import { BusinessInboxController } from '../../../src/modules/social/inbox/business-inbox.controller.js';
import { BusinessInboxService } from '../../../src/modules/social/inbox/business-inbox.service.js';
import { BusinessThreadsService } from '../../../src/modules/social/inbox/business-threads.service.js';
import { MessagingRulesService } from '../../../src/modules/social/messaging/messaging-rules.service.js';
import {
  FakeConversationStore,
  FakeSocialEvents,
  FakeSpamLimiter,
} from '../social/support/social-fakes.js';
import {
  BILLING,
  MANAGER,
  ORGANIZER,
  VENUE,
  bookingRow,
  harness,
} from './support/restaurant-fakes.js';

const CUSTOMER_SERVICE = 'aaaaaaaa-0000-4000-8000-00000000a004';
const OTHER_BUSINESS_MANAGER = 'aaaaaaaa-0000-4000-8000-00000000a005';
const ELSEWHERE = 'dddddddd-0000-4000-8000-00000000d0ff';

/** One venue's team, as `user_roles` would hold it. */
const GRANTS = new Map<string, RoleGrant[]>([
  [MANAGER, [{ role: 'business.manager', scopeId: VENUE }]],
  [BILLING, [{ role: 'business.billing_only', scopeId: VENUE }]],
  [CUSTOMER_SERVICE, [{ role: 'business.customer_service', scopeId: VENUE }]],
  [OTHER_BUSINESS_MANAGER, [{ role: 'business.manager', scopeId: ELSEWHERE }]],
]);

/** `RbacService` answered from the shipped catalogue. */
const catalogueRbac = {
  can: async (userId: string, permission: PermissionKey, scopeId?: string) =>
    grantsAllow(GRANTS.get(userId) ?? [], permission, scopeId),
  assignmentsAt: async (scopeId: string) =>
    [...GRANTS].flatMap(([userId, grants]) =>
      grants.filter((grant) => grant.scopeId === scopeId).map(() => ({ userId })),
    ),
} as unknown as RbacService;

function threadsService(store: FakeConversationStore) {
  const inbox = new BusinessInboxService(
    store as never,
    catalogueRbac,
    new MessagingRulesService({ get: async () => undefined } as never),
    new FakeSpamLimiter() as never,
    new FakeSocialEvents() as never,
    // P84b: the two gates on rendering `conversations.ai_summary`. This suite
    // is about who may *see* a thread, so they are simply on.
    { get: async () => true } as never,
    { isOn: async () => true } as never,
  );
  const lines: string[] = [];
  const messages = {
    appendSystem: async (_conversationId: string, body: string) => {
      lines.push(body);
    },
  };
  const dataSource = { transaction: async <T>(run: (m: unknown) => Promise<T>) => run({}) };
  const service = new BusinessThreadsService(
    dataSource as never,
    store as never,
    inbox,
    messages as never,
    new FakeSocialEvents() as never,
  );
  return { service, lines };
}

function contextFor(
  controller: new (...args: never[]) => unknown,
  handler: string,
  userId: string,
): ExecutionContext {
  const request = {
    user: { id: userId, roles: [], impersonatedBy: null },
    params: { businessId: VENUE },
  };
  return {
    getHandler: () => (controller.prototype as Record<string, unknown>)[handler],
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

async function admitted(
  controller: new (...args: never[]) => unknown,
  handler: string,
  userId: string,
): Promise<boolean> {
  const guard = new RolesGuard(new Reflector(), catalogueRbac);
  try {
    return await guard.canActivate(contextFor(controller, handler, userId));
  } catch (error) {
    if (error instanceof ForbiddenException) return false;
    throw error;
  }
}

describe('the Venue request thread’s participants', () => {
  it('puts the Manager on the business side and leaves Billing Only out', async () => {
    const store = new FakeConversationStore();
    const { service, lines } = threadsService(store);

    const opened = await service.openSystemThread({
      businessId: VENUE,
      customerId: ORGANIZER,
      subjectType: 'venue_booking',
      subjectId: 'ffffffff-0000-4000-8000-0000000000b1',
      title: 'Venue request · Cocktail night',
      body: 'Venue request for “Cocktail night”.',
    });

    const people = await store.participantsOf(opened.conversationId);
    const business = people.filter((row) => row.role === 'business').map((row) => row.userId);
    expect(business).toContain(MANAGER);
    expect(business).toContain(CUSTOMER_SERVICE);
    expect(business).not.toContain(BILLING);
    expect(business).not.toContain(OTHER_BUSINESS_MANAGER);
    expect(people.find((row) => row.userId === ORGANIZER)?.role).toBe('member');
    expect(lines).toEqual(['Venue request for “Cocktail night”.']);
  });

  it('is opened once per subject: a redelivery gets the same thread and writes nothing', async () => {
    const store = new FakeConversationStore();
    const { service, lines } = threadsService(store);
    const input = {
      businessId: VENUE,
      customerId: ORGANIZER,
      subjectType: 'venue_booking',
      subjectId: 'ffffffff-0000-4000-8000-0000000000b2',
      title: 't',
      body: 'b',
    };

    const first = await service.openSystemThread(input);
    const second = await service.openSystemThread(input);

    expect(second).toEqual({ conversationId: first.conversationId, created: false });
    expect(lines).toHaveLength(1);
  });

  it('notifies exactly that team about a new request', async () => {
    const store = new FakeConversationStore();
    const { service } = threadsService(store);
    expect([...(await service.businessTeam(VENUE))].toSorted()).toEqual(
      [MANAGER, CUSTOMER_SERVICE].toSorted(),
    );
  });
});

describe('opening the thread in the business inbox', () => {
  it('admits the Manager and refuses Billing Only', async () => {
    expect(await admitted(BusinessInboxController, 'thread', MANAGER)).toBe(true);
    expect(await admitted(BusinessInboxController, 'list', MANAGER)).toBe(true);
    expect(await admitted(BusinessInboxController, 'thread', BILLING)).toBe(false);
    expect(await admitted(BusinessInboxController, 'list', BILLING)).toBe(false);
  });

  it('refuses a Manager of a different business', async () => {
    expect(await admitted(BusinessInboxController, 'thread', OTHER_BUSINESS_MANAGER)).toBe(false);
  });
});

describe('acting on the request', () => {
  it.each(['accept', 'decline', 'proposeTime', 'list', 'get', 'routing'])(
    '%s admits the Manager and refuses Billing Only',
    async (handler) => {
      expect(await admitted(VenueBookingsController, handler, MANAGER)).toBe(true);
      expect(await admitted(VenueBookingsController, handler, BILLING)).toBe(false);
    },
  );

  it('gates every decision on venue.book, and no read', () => {
    const reflector = new Reflector();
    const gateOf = (handler: string) =>
      reflector.get<unknown>(
        REQUIRES_KEY,
        (VenueBookingsController.prototype as unknown as Record<string, () => void>)[handler]!,
      );

    expect(['accept', 'decline', 'proposeTime'].map(gateOf)).toEqual([
      'venue.book',
      'venue.book',
      'venue.book',
    ]);
    // P54's routing panel is a read like the other two: a plan lapse must not
    // hide how a venue's inbox is wired.
    expect(['list', 'get', 'routing'].map(gateOf)).toEqual([undefined, undefined, undefined]);
  });

  /**
   * `routing` is declared before `:bookingId`, and it has to stay that way.
   *
   * Nest matches in declaration order, so a `routing` handler added below the
   * parameterised read would never be reached — `GET …/venue-bookings/routing`
   * would be parsed as a booking id and refused as a malformed uuid. That is a
   * 400 on a panel that looks like a missing feature, so the ordering is
   * asserted rather than commented.
   */
  it('declares the literal routing route before the parameterised one', () => {
    const order = Object.getOwnPropertyNames(VenueBookingsController.prototype);
    expect(order.indexOf('routing')).toBeGreaterThan(-1);
    expect(order.indexOf('routing')).toBeLessThan(order.indexOf('get'));
  });

  it('declares the literal calendar route before the parameterised one (TASK-241a)', () => {
    const order = Object.getOwnPropertyNames(VenueBookingsController.prototype);
    expect(order.indexOf('calendar')).toBeGreaterThan(-1);
    expect(order.indexOf('calendar')).toBeLessThan(order.indexOf('get'));
  });

  it('serves the controller through the service, rendering the booking without its decider', async () => {
    const { service, store } = harness();
    const booking = store.seed(bookingRow({ decidedBy: MANAGER, preorder: [] }));
    const controller = new VenueBookingsController(service);

    const listed = await controller.list({ businessId: VENUE }, {});
    expect(listed.total).toBe(1);
    expect(JSON.stringify(listed)).not.toContain(MANAGER);

    const declined = await controller.decline(
      { id: MANAGER } as never,
      { businessId: VENUE, bookingId: booking.id },
      { notes: 'Sorry' },
    );
    expect(declined).toMatchObject({ status: 'declined', notes: 'Sorry', proposedSlot: null });

    await expect(
      controller.get({ businessId: 'dddddddd-0000-4000-8000-00000000d0ee', bookingId: booking.id }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
