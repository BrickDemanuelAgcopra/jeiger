/**
 * The two audience sources and the registry they register into (P88a).
 *
 * Audience resolution is decided in two places: the service picks the rule,
 * and the owner's source maps it onto its own rows. This file holds each owner
 * to its half — which statuses each event audience reads, that a group answers
 * `members` alone, which subject states can be addressed, and who the owner's
 * rule admits. The SQL behind each store method is the integration suite's.
 */

import { BroadcastAudienceSchema } from '@jeiger/contracts';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it, vi } from 'vitest';

import { GroupBroadcastAudience } from '../../../src/modules/group/broadcasts/group-broadcast-audience.js';
import type { GroupStore } from '../../../src/modules/group/group.store.js';
import { BroadcastAudienceRegistry } from '../../../src/modules/notification/broadcasts/broadcast-audience.registry.js';
import { SendBroadcastDto } from '../../../src/modules/notification/broadcasts/broadcast.dto.js';
import {
  audienceOf,
  BroadcastsController,
} from '../../../src/modules/notification/broadcasts/broadcasts.controller.js';
import { EventBroadcastAudience } from '../../../src/modules/rsvp/contributors/event-broadcast-audience.js';
import type { EventRsvpsPort } from '../../../src/modules/event/rsvps/event-rsvps.port.js';
import type { RsvpStore } from '../../../src/modules/rsvp/rsvp.store.js';

const GROUP = '11111111-1111-4111-8111-111111111111';
const EVENT = '33333333-3333-4333-8333-333333333333';
const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('BroadcastAudienceRegistry', () => {
  it('holds one source per subject type and refuses a second', () => {
    const registry = new BroadcastAudienceRegistry();
    const group = new GroupBroadcastAudience(registry, {} as GroupStore, {} as never);
    group.onModuleInit();
    expect(registry.registeredTypes()).toEqual(['group']);
    expect(() => {
      group.onModuleInit();
    }).toThrow('already registered');
  });

  it('refuses a subject type nobody registered', () => {
    expect(() => new BroadcastAudienceRegistry().sourceFor('event')).toThrow(
      'No module answers broadcasts about "event"',
    );
  });
});

describe('GroupBroadcastAudience', () => {
  function build(status: string, allowed = true) {
    const store = {
      findById: vi.fn(async () => ({ status, name: 'Trail Runners' })),
      activeMemberCount: vi.fn(async () => 7),
      activeMemberPage: vi.fn(async (_id: string, _after: string | null, limit: number) =>
        ['a', 'b', 'c'].slice(0, limit),
      ),
      activeMembersAmong: vi.fn(async () => [
        { userId: ALICE, joinedAt: new Date('2026-01-02T00:00:00.000Z'), customTitle: '=Captain' },
      ]),
    };
    const rbac = { can: vi.fn(async () => allowed) };
    return {
      source: new GroupBroadcastAudience(
        new BroadcastAudienceRegistry(),
        store as unknown as GroupStore,
        rbac as never,
      ),
      store,
      rbac,
    };
  }

  it('addresses an approved group only', async () => {
    expect(await build('approved').source.describe(GROUP)).toEqual({ name: 'Trail Runners' });
    for (const status of ['pending', 'rejected', 'closed', 'suspended', 'deleted']) {
      // oxlint-disable-next-line no-await-in-loop -- one status at a time
      expect(await build(status).source.describe(GROUP)).toBeNull();
    }
  });

  it('asks permission.group.broadcast at the group', async () => {
    const { source, rbac } = build('approved', false);
    expect(await source.mayBroadcast(ALICE, GROUP)).toBe(false);
    expect(rbac.can).toHaveBeenCalledWith(ALICE, 'permission.group.broadcast', GROUP);
  });

  it('answers members from the active-member reads, and nothing else', async () => {
    const { source, store } = build('approved');
    expect(await source.count(GROUP, 'members')).toBe(7);
    expect(await source.page(GROUP, 'members', null, 3)).toEqual({
      userIds: ['a', 'b', 'c'],
      nextCursor: 'c',
    });
    // A short page is the last page.
    expect(await source.page(GROUP, 'members', 'c', 5)).toEqual({
      userIds: ['a', 'b', 'c'],
      nextCursor: null,
    });
    expect(store.activeMemberPage).toHaveBeenLastCalledWith(GROUP, 'c', 5);
    await expect(source.count(GROUP, 'going')).rejects.toThrow('no "going" audience');
  });

  it('exports when somebody joined and their title, as the directory shows them', async () => {
    const cells = await build('approved').source.exportCells(GROUP, [ALICE]);
    expect(cells.get(ALICE)).toEqual(['2026-01-02T00:00:00.000Z', '=Captain']);
    expect(await build('approved').source.among(GROUP, [ALICE, 'x'])).toEqual(new Set([ALICE]));
  });
});

describe('EventBroadcastAudience', () => {
  function build(
    role: 'editor' | 'host' | 'none' = 'editor',
    status = 'published',
    type = 'standard',
  ) {
    const store = {
      rsvpCountWith: vi.fn(async () => 4),
      rsvpPageWith: vi.fn(
        async (
          _eventId: string,
          _statuses: readonly string[],
          _after: string | null,
          _limit: number,
        ) => [ALICE],
      ),
      activeWaitlistCount: vi.fn(async () => 2),
      activeWaitlistPage: vi.fn(async () => ['w1', 'w2']),
      broadcastFactsAmong: vi.fn(async () => [
        {
          userId: ALICE,
          status: 'going',
          guests: 1,
          respondedAt: new Date('2026-09-01T10:00:00.000Z'),
          attendance: 'checked_in',
        },
      ]),
    };
    const events: EventRsvpsPort = {
      factsFor: vi.fn(
        async () => ({ status, type, title: status === 'archived' ? null : 'Sunset 10k' }) as never,
      ),
      visibleTo: vi.fn(),
      roleOf: vi.fn(async () => role),
    };
    return {
      source: new EventBroadcastAudience(
        new BroadcastAudienceRegistry(),
        store as unknown as RsvpStore,
        events,
        // TASK-174: no Meetup here — the P88a audiences apply.
        { applies: async () => false } as never,
      ),
      store,
    };
  }

  it('reads each RSVP audience at its own statuses', async () => {
    const { source, store } = build();
    await source.page(EVENT, 'attendees', null, 10);
    await source.page(EVENT, 'going', null, 10);
    await source.page(EVENT, 'maybe', null, 10);
    expect(store.rsvpPageWith.mock.calls.map((call) => call[1])).toEqual([
      ['going', 'maybe'],
      ['going'],
      ['maybe'],
    ]);
    await source.count(EVENT, 'attendees');
    expect(store.rsvpCountWith).toHaveBeenLastCalledWith(EVENT, ['going', 'maybe']);
  });

  it('reads the waitlist from the live queue, never from RSVPs', async () => {
    const { source, store } = build();
    expect(await source.count(EVENT, 'waitlist')).toBe(2);
    expect(await source.page(EVENT, 'waitlist', null, 2)).toEqual({
      userIds: ['w1', 'w2'],
      nextCursor: 'w2',
    });
    expect(store.rsvpPageWith).not.toHaveBeenCalled();
    await expect(source.count(EVENT, 'members')).rejects.toThrow('no "members" audience');
  });

  it('admits an editor and a host, and nobody else', async () => {
    expect(await build('editor').source.mayBroadcast(ALICE, EVENT)).toBe(true);
    expect(await build('host').source.mayBroadcast(ALICE, EVENT)).toBe(true);
    expect(await build('none').source.mayBroadcast(ALICE, EVENT)).toBe(false);
  });

  it('addresses anything but a draft — a cancelled event included', async () => {
    expect(await build('editor', 'draft').source.describe(EVENT)).toBeNull();
    expect(await build('editor', 'cancelled').source.describe(EVENT)).toEqual({
      name: 'Sunset 10k',
    });
    expect(await build('editor', 'archived').source.describe(EVENT)).toEqual({ name: 'An event' });
  });

  it('describes an official event as the platform speaking (P88f, PRD §12 q703)', async () => {
    expect(await build('editor', 'published', 'community').source.describe(EVENT)).toEqual({
      name: 'Sunset 10k',
      sentAs: 'platform',
    });
    // Every other kind is its sender's, as before.
    expect(await build('editor', 'published', 'meetup').source.describe(EVENT)).toEqual({
      name: 'Sunset 10k',
    });
  });

  it('exports what the attendee list shows', async () => {
    const cells = await build().source.exportCells(EVENT, [ALICE]);
    expect(cells.get(ALICE)).toEqual(['going', 1, '2026-09-01T10:00:00.000Z', 'checked_in']);
  });
});

describe('BroadcastsController route order', () => {
  it('declares the literal audience routes before :id, which would refuse them with a 400', () => {
    // Nest registers a controller's routes in prototype order, and `:id` takes
    // anything; `audience` is not a uuid, so reaching `detail` is a 400 rather
    // than a fall-through (P54's rule, asserted rather than remembered).
    const order = Object.getOwnPropertyNames(BroadcastsController.prototype);
    expect(order.indexOf('preview')).toBeLessThan(order.indexOf('detail'));
    expect(order.indexOf('export')).toBeLessThan(order.indexOf('detail'));
    // P88d's composer read: `rules` is not a uuid either.
    expect(order.indexOf('rules')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('rules')).toBeLessThan(order.indexOf('detail'));
  });
});

describe('the send body, as the ValidationPipe hands it over', () => {
  /*
   * Found by a live api-core, not by the service tests (which never built a
   * DTO): `class-transformer` gives `SendBroadcastDto.audience` an own
   * `userIds: undefined` property, and `.strict()` refused every body.
   */
  const dto = (audience: Record<string, unknown>) =>
    plainToInstance(SendBroadcastDto, {
      subjectType: 'group',
      subjectId: GROUP,
      audience,
      title: 't',
      body: 'b',
    });

  it('carries the own undefined property the strict schema refuses', () => {
    const body = dto({ kind: 'members' });
    expect(Object.hasOwn(body.audience, 'userIds')).toBe(true);
    expect(BroadcastAudienceSchema.safeParse(body.audience).success).toBe(false);
  });

  it('parses once audienceOf has made it a plain object', () => {
    expect(BroadcastAudienceSchema.parse(audienceOf(dto({ kind: 'members' }).audience))).toEqual({
      kind: 'members',
    });
    expect(
      BroadcastAudienceSchema.parse(audienceOf(dto({ kind: 'custom', userIds: [ALICE] }).audience)),
    ).toEqual({ kind: 'custom', userIds: [ALICE] });
    // A rule audience that names people is still refused.
    expect(
      BroadcastAudienceSchema.safeParse(
        audienceOf(dto({ kind: 'members', userIds: [ALICE] }).audience),
      ).success,
    ).toBe(false);
  });
});
