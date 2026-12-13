/* oxlint-disable no-await-in-loop -- the matrix runs one role and one action at a time, in order. */
/**
 * Co-hosts against PostgreSQL (TASK-171 · `EVT-14`; PRD §12 q1268, q1271).
 *
 * The real migration, the real stores, the real `EventAccess`, `EventService`
 * and `CohostService` — only the edges (audit sink, bus, notifications, the
 * picker's "people you know") are stand-ins. What it proves:
 *
 *  1. **The editor matrix.** Every editor action the event module offers —
 *     each goes through `EventAccess.loadEditable`, which every other editor
 *     route (participants, cost share, comments, the planner) also calls —
 *     against the creator, a pending co-host, an accepted co-host, a guest on
 *     the list and a stranger; and the creator-only ones (the co-host list's
 *     changes, the hand-over, deleting a draft) refused to an accepted co-host.
 *  2. **The flag is the switch**: off, an accepted co-host edits nothing.
 *  3. **The database's own rules**: the status CHECK, "only pending is
 *     unanswered", nobody invites themself.
 *  4. **The cap holds under a race**: two invitations for the last place, one
 *     wins (the event row lock).
 *  5. **The hand-over**: before Send it moves the organizer and keeps the old
 *     creator as an accepted co-host; after Send it is refused (q1271).
 *  6. **Erasure** removes the account's rows and stops naming it as inviter.
 */

import { randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateEventCohosts1789012500000 } from '../../src/migrations/1789012500000-CreateEventCohosts.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { EventAccess } from '../../src/modules/event/access/event-access.service.js';
import { CohostService } from '../../src/modules/event/cohosts/cohost.service.js';
import { EventCohostStore } from '../../src/modules/event/cohosts/event-cohost.store.js';
import { EventRejectedError } from '../../src/modules/event/event-errors.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { EventService } from '../../src/modules/event/lifecycle/event.service.js';
import { NetworkEventRules } from '../../src/modules/event/network/network-event-rules.js';
import { OfficialEventRules } from '../../src/modules/event/official/official-event-rules.js';
import { EventOnlineRules } from '../../src/modules/event/online/event-online-rules.js';
import { fakeConfig as fakeEventConfig } from '../modules/event/support/event-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const HOUR = 3_600_000;
const ENTITLEMENT = {} as never;

type Outcome = 'ok' | 'not_found' | 'not_permitted' | 'other';

async function outcomeOf(run: () => Promise<unknown>): Promise<Outcome> {
  try {
    await run();
    return 'ok';
  } catch (error) {
    if (error instanceof EventRejectedError) {
      if (error.reason === 'not_found') return 'not_found';
      if (error.reason === 'not_permitted') return 'not_permitted';
    }
    return 'other';
  }
}

describe('co-hosts (EVT-14)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateEventDrafts1789001600000().up(runner);
      await new CreateEventTables1789002500000().up(runner);
      await new EventVisibility1789016900000().up(runner);
      await new EventThemeQuantity1789012860000().up(runner);
      await new EventThemeVariant1789018240000().up(runner);
      await new NetworkEvents1789009500000().up(runner);
      await new SuggestADate1789004600000().up(runner);
      await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
      await new CreateEventCohosts1789012500000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE events CASCADE');
  });

  function world(options: { max?: number } = {}) {
    const flag = { on: true };
    const eventStore = new EventStore(dataSource);
    const cohostStore = new EventCohostStore(dataSource);
    const flags = { isOn: vi.fn(async () => flag.on) };
    const rbac = { can: vi.fn(async () => false) };
    const groups = {
      contextFor: vi.fn(async () => undefined),
      contextsFor: vi.fn(async () => new Map()),
      activeMemberIds: vi.fn(async () => []),
      isActiveMember: vi.fn(async () => false),
    };
    const networkRules = new NetworkEventRules(
      rbac as never,
      {
        contextFor: async () => undefined,
        contextsFor: async () => new Map(),
        activeGroupIds: async () => [],
      } as never,
      groups as never,
    );
    const access = new EventAccess(
      eventStore,
      rbac as never,
      groups as never,
      networkRules,
      cohostStore,
      flags as never,
    );
    const audit = {
      record: vi.fn(async (_entry: { action: string }, _manager?: unknown) => undefined),
    };
    const eventConfig = fakeEventConfig({ 'event.min_lead_minutes': 0 });
    const events = new EventService(
      dataSource,
      eventStore,
      access,
      {
        assertAttributes: async () => undefined,
        assertVenueBooking: async () => undefined,
      } as never,
      eventConfig,
      rbac as never,
      audit as never,
      {
        published: vi.fn(async () => undefined),
        updated: vi.fn(async () => undefined),
        cancelled: vi.fn(async () => undefined),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { assign: async () => [], assignedTo: async () => [] } as never,
      { ancestors: async () => [], get: async () => undefined } as never,
      { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) } as never,
      groups as never,
      { record: async () => undefined } as never,
      new EventOnlineRules(eventConfig),
      { reanchor: async () => undefined, delete: async () => undefined } as never,
      { assertEligible: async () => undefined } as never,
      { displayNamesOf: async () => new Map() } as never,
      new OfficialEventRules({ allowsFeature: async () => true } as never, rbac as never),
      networkRules,
    );
    const knows = vi.fn(async () => true);
    const announcer = {
      invited: vi.fn(async () => undefined),
      answered: vi.fn(async () => undefined),
    };
    const cohosts = new CohostService(
      dataSource,
      access,
      eventStore,
      cohostStore,
      { knows } as never,
      flags as never,
      { get: vi.fn(async () => options.max ?? 10) } as never,
      audit as never,
      announcer as never,
      {
        displayNamesOf: async (ids: readonly string[]) =>
          new Map(ids.map((id) => [id, `Person ${id.slice(0, 4)}`])),
      } as never,
    );
    return { flag, events, cohosts, cohostStore, access, eventStore, audit, knows, announcer };
  }

  async function seedMeetup(organizer: string, status: 'draft' | 'published' = 'draft') {
    const [event] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO events (type, status, organizer_user_id, title, starts_at, duration_min,
                           timezone, currency, published_at)
       VALUES ('meetup', $2, $1, 'Supper', $3, 90, 'Europe/Berlin', 'EUR', $4)
       RETURNING id`,
      [
        organizer,
        status,
        new Date(Date.now() + 96 * HOUR),
        status === 'published' ? new Date() : null,
      ],
    );
    return event!.id;
  }

  async function addGuest(eventId: string, userId: string): Promise<void> {
    await dataSource.query(
      `INSERT INTO event_participants (event_id, user_id, name) VALUES ($1, $2, 'Guest')`,
      [eventId, userId],
    );
  }

  /** A creator, a pending co-host, an accepted co-host, a guest and a stranger on one Meetup. */
  async function cast(w: ReturnType<typeof world>) {
    const people = {
      creator: randomUUID(),
      pending: randomUUID(),
      accepted: randomUUID(),
      guest: randomUUID(),
      stranger: randomUUID(),
    };
    const eventId = await seedMeetup(people.creator);
    const creator = { userId: people.creator, entitlement: ENTITLEMENT };
    await w.cohosts.invite(creator, eventId, people.pending);
    await w.cohosts.invite(creator, eventId, people.accepted);
    await w.cohosts.answer(people.accepted, eventId, 'accept');
    await addGuest(eventId, people.guest);
    return { people, eventId };
  }

  describe('the editor matrix', () => {
    const ROLES = ['creator', 'pending', 'accepted', 'guest', 'stranger'] as const;

    it('lets the creator and an accepted co-host edit, and nobody else', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      const actorOf = (userId: string) => ({ userId, entitlement: ENTITLEMENT });

      const editorActions: Record<string, (userId: string) => Promise<unknown>> = {
        'loadEditable (participants, cost share, comments, planner)': async (userId) =>
          w.access.loadEditable(userId, eventId),
        'update the details': async (userId) =>
          w.events.update(actorOf(userId), eventId, { description: `by ${userId.slice(0, 4)}` }),
        'list co-hosts': async (userId) => w.cohosts.list(userId, eventId),
      };
      const expected: Record<(typeof ROLES)[number], Outcome> = {
        creator: 'ok',
        pending: 'not_found',
        accepted: 'ok',
        guest: 'not_found',
        stranger: 'not_found',
      };
      for (const [name, action] of Object.entries(editorActions)) {
        for (const role of ROLES) {
          expect(await outcomeOf(async () => action(people[role])), `${name} × ${role}`).toBe(
            expected[role],
          );
        }
      }
    });

    it('keeps the co-host list, the hand-over and deleting a draft the creator’s', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      const other = randomUUID();
      const creatorOnly: Record<string, (userId: string) => Promise<unknown>> = {
        invite: async (userId) =>
          w.cohosts.invite({ userId, entitlement: ENTITLEMENT }, eventId, other),
        remove: async (userId) => w.cohosts.remove(userId, eventId, people.pending),
        'hand over': async (userId) => w.cohosts.handOver(userId, eventId, people.accepted),
        'delete the draft': async (userId) => w.events.delete(userId, eventId),
      };
      for (const [name, action] of Object.entries(creatorOnly)) {
        expect(await outcomeOf(async () => action(people.accepted)), `${name} × accepted`).toBe(
          'not_permitted',
        );
        for (const role of ['pending', 'guest', 'stranger'] as const) {
          expect(await outcomeOf(async () => action(people[role])), `${name} × ${role}`).toBe(
            'not_found',
          );
        }
      }
      // And the creator may (the hand-over last: it changes who the creator is).
      expect(await outcomeOf(async () => creatorOnly['invite']!(people.creator))).toBe('ok');
      expect(await outcomeOf(async () => creatorOnly['remove']!(people.creator))).toBe('ok');
      expect(await outcomeOf(async () => creatorOnly['hand over']!(people.creator))).toBe('ok');
    });

    it('lets an accepted co-host cancel, and the row says who did', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      await dataSource.query(
        `UPDATE events SET status = 'published', published_at = now() WHERE id = $1`,
        [eventId],
      );
      expect(await outcomeOf(async () => w.events.cancel(people.pending, eventId, 'No.'))).toBe(
        'not_found',
      );
      await w.events.cancel(people.accepted, eventId, 'Rained out.');
      const [row] = await dataSource.query<{ status: string; cancelled_by: string }[]>(
        `SELECT status, cancelled_by FROM events WHERE id = $1`,
        [eventId],
      );
      expect(row).toEqual({ status: 'cancelled', cancelled_by: people.accepted });
    });

    it('shows a draft to whoever was asked to co-host it, and to no guest or stranger', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      const event = await w.access.load(eventId);
      expect(await w.access.canView(people.pending, event)).toBe(true);
      expect(await w.access.canView(people.accepted, event)).toBe(true);
      expect(await w.access.canView(people.guest, event)).toBe(false);
      expect(await w.access.canView(people.stranger, event)).toBe(false);
      w.flag.on = false;
      expect(await w.access.canView(people.pending, event)).toBe(false);
    });

    it('turns every co-host back into a stranger while the flag is off', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      w.flag.on = false;
      expect(await outcomeOf(async () => w.access.loadEditable(people.accepted, eventId))).toBe(
        'not_found',
      );
      expect(await outcomeOf(async () => w.access.loadEditable(people.creator, eventId))).toBe(
        'ok',
      );
      expect(await w.cohosts.list(people.creator, eventId)).toMatchObject({
        open: false,
        items: [],
      });
      expect(await w.cohosts.invitationsFor(people.pending)).toEqual({ items: [] });
    });
  });

  describe('invitations and answers', () => {
    it('lists pending and accepted, oldest first, and re-invites a declined person', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      const list = await w.cohosts.list(people.creator, eventId);
      expect(list).toMatchObject({ open: true, manage: true, max: 10 });
      expect(list.items.map((item) => [item.userId, item.status])).toEqual([
        [people.pending, 'pending'],
        [people.accepted, 'accepted'],
      ]);
      expect((await w.cohosts.list(people.accepted, eventId)).manage).toBe(false);

      await w.cohosts.answer(people.pending, eventId, 'decline');
      expect((await w.cohosts.list(people.creator, eventId)).items).toHaveLength(1);
      await w.cohosts.invite(
        { userId: people.creator, entitlement: ENTITLEMENT },
        eventId,
        people.pending,
      );
      const again = await w.cohostStore.find(eventId, people.pending);
      expect(again).toMatchObject({ status: 'pending', answeredAt: null });
    });

    it('refuses a second invitation, the creator, and somebody they do not know', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      const creator = { userId: people.creator, entitlement: ENTITLEMENT };
      await expect(w.cohosts.invite(creator, eventId, people.pending)).rejects.toMatchObject({
        reason: 'duplicate_participant',
      });
      await expect(w.cohosts.invite(creator, eventId, people.accepted)).rejects.toMatchObject({
        reason: 'duplicate_participant',
      });
      await expect(w.cohosts.invite(creator, eventId, people.creator)).rejects.toMatchObject({
        reason: 'invalid',
      });
      w.knows.mockResolvedValueOnce(false);
      await expect(w.cohosts.invite(creator, eventId, randomUUID())).rejects.toMatchObject({
        reason: 'invitee_not_eligible',
      });
    });

    it('answers only the invitee’s own pending row', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      for (const userId of [people.accepted, people.guest, people.creator]) {
        expect(await outcomeOf(async () => w.cohosts.answer(userId, eventId, 'accept'))).toBe(
          'not_found',
        );
      }
      await w.cohosts.answer(people.pending, eventId, 'accept');
      expect(w.announcer.answered).toHaveBeenCalledWith(
        expect.objectContaining({ id: eventId }),
        people.pending,
        'accept',
        expect.any(Date),
      );
    });

    it('lists the invitee’s waiting invitations with who asked', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      expect(await w.cohosts.invitationsFor(people.pending)).toEqual({
        items: [
          {
            eventId,
            eventTitle: 'Supper',
            invitedByName: `Person ${people.creator.slice(0, 4)}`,
            invitedAt: expect.any(String),
          },
        ],
      });
      expect(await w.cohosts.invitationsFor(people.accepted)).toEqual({ items: [] });
    });

    it('lets a co-host leave, and the creator take anybody off', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      await w.cohosts.remove(people.accepted, eventId, people.accepted);
      expect(await w.cohostStore.find(eventId, people.accepted)).toMatchObject({
        status: 'removed',
      });
      expect(await outcomeOf(async () => w.access.loadEditable(people.accepted, eventId))).toBe(
        'not_found',
      );
      await w.cohosts.remove(people.creator, eventId, people.pending);
      expect(await w.cohostStore.find(eventId, people.pending)).toMatchObject({
        status: 'removed',
      });
      const actions = w.audit.record.mock.calls.map(([entry]) => entry.action);
      expect(actions).toEqual(
        expect.arrayContaining([
          'event.cohost.leave',
          'event.cohost.remove',
          'event.cohost.accept',
        ]),
      );
    });
  });

  describe('the database', () => {
    it('holds the status, the unanswered and the self rules', async () => {
      const organizer = randomUUID();
      const eventId = await seedMeetup(organizer);
      const insert = async (
        status: string,
        answered: Date | null,
        user = randomUUID(),
        by = organizer,
      ) =>
        dataSource.query(
          `INSERT INTO event_cohosts (event_id, user_id, status, invited_by, answered_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [eventId, user, status, by, answered],
        );
      await expect(insert('maybe', new Date())).rejects.toThrow(/event_cohosts_status_check/u);
      await expect(insert('pending', new Date())).rejects.toThrow(/event_cohosts_answered_check/u);
      await expect(insert('accepted', null)).rejects.toThrow(/event_cohosts_answered_check/u);
      await expect(insert('pending', null, organizer, organizer)).rejects.toThrow(
        /event_cohosts_self_check/u,
      );
      await expect(insert('pending', null)).resolves.toBeDefined();
    });

    it('goes with its event', async () => {
      const w = world();
      const { eventId } = await cast(w);
      await dataSource.query(`DELETE FROM events WHERE id = $1`, [eventId]);
      const [row] = await dataSource.query<{ count: string }[]>(
        `SELECT count(*) FROM event_cohosts WHERE event_id = $1`,
        [eventId],
      );
      expect(row?.count).toBe('0');
    });
  });

  describe('the cap', () => {
    it('lets one of two racing invitations take the last place', async () => {
      const w = world({ max: 1 });
      const creatorId = randomUUID();
      const eventId = await seedMeetup(creatorId);
      const creator = { userId: creatorId, entitlement: ENTITLEMENT };
      const results = await Promise.allSettled([
        w.cohosts.invite(creator, eventId, randomUUID()),
        w.cohosts.invite(creator, eventId, randomUUID()),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const refused = results.find((result) => result.status === 'rejected');
      expect((refused as PromiseRejectedResult).reason).toMatchObject({ reason: 'too_many' });
      expect(await w.cohostStore.countLive(eventId)).toBe(1);
    });
  });

  describe('the hand-over (q1271)', () => {
    it('makes the co-host the creator and keeps the old creator a co-host', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      await w.cohosts.handOver(people.creator, eventId, people.accepted);
      const [row] = await dataSource.query<{ organizer_user_id: string }[]>(
        `SELECT organizer_user_id FROM events WHERE id = $1`,
        [eventId],
      );
      expect(row?.organizer_user_id).toBe(people.accepted);
      expect(await w.cohostStore.find(eventId, people.accepted)).toBeUndefined();
      expect(await w.cohostStore.find(eventId, people.creator)).toMatchObject({
        status: 'accepted',
        invitedBy: people.accepted,
      });
      // The old creator still edits, as a co-host, and can no longer manage co-hosts.
      expect(await outcomeOf(async () => w.access.loadEditable(people.creator, eventId))).toBe(
        'ok',
      );
      expect(
        await outcomeOf(async () => w.cohosts.remove(people.creator, eventId, people.pending)),
      ).toBe('not_permitted');
      expect(w.audit.record.mock.calls.map(([entry]) => entry.action)).toContain(
        'event.creator.handover',
      );
    });

    it('refuses once the invitations have gone out, and to a pending co-host', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      await expect(
        w.cohosts.handOver(people.creator, eventId, people.pending),
      ).rejects.toMatchObject({
        reason: 'invalid',
      });
      await dataSource.query(`UPDATE events SET state = 'Sent' WHERE id = $1`, [eventId]);
      await expect(
        w.cohosts.handOver(people.creator, eventId, people.accepted),
      ).rejects.toMatchObject({ reason: 'illegal_transition' });
    });
  });

  describe('erasure', () => {
    it('removes the account’s rows and stops naming it as the inviter', async () => {
      const w = world();
      const { people, eventId } = await cast(w);
      expect(await w.cohostStore.eraseUser(people.accepted)).toBe(1);
      expect(await w.cohostStore.find(eventId, people.accepted)).toBeUndefined();
      await w.cohostStore.eraseUser(people.creator);
      expect(await w.cohostStore.find(eventId, people.pending)).toMatchObject({
        status: 'pending',
        invitedBy: null,
      });
    });
  });
});
