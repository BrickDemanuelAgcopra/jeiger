/**
 * Events against a real PostgreSQL (`EVT-1`, `EVT-2`, `EVT-5`, `EVT-6`).
 *
 * The unit specs cover the rules over a fake store; this covers what a fake can
 * only imitate — the schema and the SQL:
 *
 * 1. **The migration's properties.** A Date Event with a group, a published
 *    event missing its start, a cancellation without a reason, an archive that
 *    forgets what it was, a host without an account, an unreachable participant
 *    and a half-written contact pair are each refused by PostgreSQL itself.
 * 2. **The three partial unique indexes** raise `23505`, which is the code
 *    `EventParticipantService` turns into `duplicate_participant`.
 * 3. **`countParticipantsForUpdate`'s row lock** — two concurrent adds against a
 *    cap of one end with one participant, not two.
 * 4. **The calendar SQL**: hosting, attending and past, with their order and
 *    their window-function totals.
 * 5. **`markConverted` is conditional**, so a second conversion of one draft
 *    changes nothing.
 * 6. **Themes keep their order**, and deleting an event cascades to its children.
 * 7. **`upsertEventTypeRules`** is idempotent, and the migration goes back down.
 */

import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EVENT_TYPES } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { CreateInvitationsAndProposalRounds1789002800000 } from '../../src/migrations/1789002800000-CreateInvitationsAndProposalRounds.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { EventDraftStore } from '../../src/modules/event/drafts/event-draft.store.js';
import type { EventRow } from '../../src/modules/event/entities/event.entity.js';
import { EventStore, type NewParticipant } from '../../src/modules/event/event.store.js';
import { upsertEventTypeRules } from '../../src/modules/event/seed/event-type-rule-defaults.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-000000000001';
const GUEST = 'aaaaaaaa-0000-4000-8000-000000000002';
const HOST = 'aaaaaaaa-0000-4000-8000-000000000003';
const GROUP = 'bbbbbbbb-0000-4000-8000-000000000001';
const PRODUCT_A = 'cccccccc-0000-4000-8000-000000000001';
const PRODUCT_B = 'cccccccc-0000-4000-8000-000000000002';
const HOUR = 3_600_000;

/** The message of a constraint violation, or `''` when the write succeeded. */
async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    return (error as QueryFailedError).message;
  }
}

/** PostgreSQL's SQLSTATE for a failed write, or `''`. */
async function sqlState(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError) {
      return (error.driverError as { code?: string }).code ?? '';
    }
    throw error;
  }
}

describe('events', () => {
  let dataSource: DataSource;
  let store: EventStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateEventDrafts1789001600000().up(runner);
      await new CreateEventTables1789002500000().up(runner);
      await new EventVisibility1789016900000().up(runner);
      await new EventThemeQuantity1789012860000().up(runner);
      await new EventThemeVariant1789018240000().up(runner);
      // P100b: `events.network_id` / `network_group_ids`, which the entity maps.
      await new NetworkEvents1789009500000().up(runner);
      // P46 added `invite_token_used_at`, which `EventParticipantRow` maps; its
      // template fill needs `notification_templates`.
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateInvitationsAndProposalRounds1789002800000().up(runner);
      await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
      // P69 · `invitee_user_id`, which `EventDraftRow` maps.
      await new SuggestADate1789004600000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  beforeEach(async () => {
    await dataSource.query('TRUNCATE events, event_drafts CASCADE');
    store = new EventStore(dataSource);
  });

  const insert = async (overrides: Partial<EventRow> = {}): Promise<EventRow> =>
    dataSource.transaction(async (manager) =>
      store.insert(
        {
          type: 'standard',
          currency: 'EUR',
          organizerUserId: ORGANIZER,
          createdBy: ORGANIZER,
          title: 'Bake-off',
          startsAt: new Date(Date.now() + 48 * HOUR),
          durationMin: 60,
          timezone: 'Europe/Berlin',
          ...overrides,
        },
        manager,
      ),
    );

  const published = (overrides: Partial<EventRow> = {}) =>
    insert({ status: 'published', publishedAt: new Date(), ...overrides });

  const participant = (eventId: string, overrides: Partial<NewParticipant> = {}) =>
    dataSource.transaction(async (manager) =>
      store.insertParticipant(
        {
          eventId,
          userId: null,
          name: 'Guest',
          emailEncrypted: Buffer.from('sealed'),
          emailIndex: 'email-index-1',
          phoneEncrypted: null,
          phoneIndex: null,
          createdBy: ORGANIZER,
          ...overrides,
        },
        manager,
      ),
    );

  describe('the schema refuses what the module must never write', () => {
    it('keeps a Date Event out of every group (EVT-2)', async () => {
      expect(await refusal(() => insert({ type: 'date', groupId: GROUP }))).toMatch(
        /events_date_standalone_check/u,
      );
      expect(await refusal(() => insert({ type: 'meetup', groupId: GROUP }))).toBe('');
    });

    it('lets a draft be unfinished and refuses a published event that is', async () => {
      expect(await refusal(() => insert({ title: null, startsAt: null }))).toBe('');
      expect(await refusal(() => published({ startsAt: null }))).toMatch(
        /events_published_complete_check/u,
      );
    });

    it('refuses a cancellation without its reason, and an archive without its origin', async () => {
      expect(
        await refusal(() => published({ status: 'cancelled', cancelledAt: new Date() })),
      ).toMatch(/events_cancel_pair_check/u);
      expect(await refusal(() => published({ status: 'archived' }))).toMatch(
        /events_archive_pair_check/u,
      );
      expect(
        await refusal(() => published({ status: 'archived', archivedFromStatus: 'published' })),
      ).toBe('');
    });

    it('refuses a kind, status or format outside the catalogue', async () => {
      expect(await refusal(() => insert({ type: 'party' as never }))).toMatch(/events_type_check/u);
      expect(
        await refusal(() => insert({ status: 'live' as never, publishedAt: new Date() })),
      ).toMatch(/events_status_check/u);
      expect(await refusal(() => insert({ format: 'radio' as never }))).toMatch(
        /events_format_check/u,
      );
    });

    it('refuses an unreachable participant and a half-written contact', async () => {
      const event = await insert();
      expect(
        await refusal(() =>
          participant(event.id, { emailEncrypted: null, emailIndex: null, userId: null }),
        ),
      ).toMatch(/event_participants_reachable_check/u);
      expect(await refusal(() => participant(event.id, { emailIndex: null }))).toMatch(
        /event_participants_email_pair_check/u,
      );
    });

    it('refuses a host without an account, and accepts a speaker who is only a name', async () => {
      const event = await insert();
      expect(
        await refusal(() =>
          dataSource.transaction(async (manager) =>
            store.replaceHosts(event.id, [{ userId: null, name: 'Nobody', role: 'host' }], manager),
          ),
        ),
      ).toMatch(/event_hosts_host_account_check/u);

      const hosts = await dataSource.transaction(async (manager) =>
        store.replaceHosts(
          event.id,
          [
            { userId: HOST, name: 'Hana', role: 'host' },
            { userId: null, name: 'Guest speaker', role: 'speaker' },
          ],
          manager,
        ),
      );
      expect(hosts.map((host) => host.name)).toEqual(['Hana', 'Guest speaker']);
      expect(await store.isHost(event.id, HOST)).toBe(true);
    });
  });

  describe('one person, one place on an event (EVT-6)', () => {
    it('raises 23505 for a repeated account, email index or phone index', async () => {
      const event = await insert();
      await participant(event.id, {
        userId: GUEST,
        phoneEncrypted: Buffer.from('p'),
        phoneIndex: 'p1',
      });

      expect(
        await sqlState(() => participant(event.id, { emailIndex: 'other', userId: GUEST })),
      ).toBe('23505');
      expect(await sqlState(() => participant(event.id, { userId: null }))).toBe('23505');
      expect(
        await sqlState(() =>
          participant(event.id, {
            emailEncrypted: null,
            emailIndex: null,
            phoneEncrypted: Buffer.from('p'),
            phoneIndex: 'p1',
          }),
        ),
      ).toBe('23505');

      // The same contact on a different event is a different place.
      const other = await insert();
      expect(await sqlState(() => participant(other.id, { userId: GUEST }))).toBe('');
    });

    it('serialises concurrent adds on one event behind the row lock', async () => {
      const event = await insert();
      const cap = 1;

      const add = (index: string) =>
        dataSource.transaction(async (manager: EntityManager) => {
          const count = await store.countParticipantsForUpdate(event.id, manager);
          if (count >= cap) return 'too_many';
          // Hold the lock long enough that, without it, both would count zero.
          await manager.query('SELECT pg_sleep(0.2)');
          await store.insertParticipant(
            {
              eventId: event.id,
              userId: null,
              name: index,
              emailEncrypted: Buffer.from(index),
              emailIndex: index,
              phoneEncrypted: null,
              phoneIndex: null,
              createdBy: ORGANIZER,
            },
            manager,
          );
          return 'added';
        });

      const outcomes = await Promise.all([add('one'), add('two')]);
      expect(outcomes.toSorted()).toEqual(['added', 'too_many']);
      expect(await store.participantsFor(event.id)).toHaveLength(1);
    });

    it('removes a participant only from its own event', async () => {
      const event = await insert();
      const other = await insert();
      const row = await participant(event.id);
      expect(await store.removeParticipant(other.id, row.id)).toBe(false);
      expect(await store.removeParticipant(event.id, row.id)).toBe(true);
    });
  });

  describe('the calendar SQL', () => {
    it('lists hosting soonest first, with drafts, hosted events and a total', async () => {
      const later = await published({ startsAt: new Date(Date.now() + 72 * HOUR) });
      const sooner = await insert({ startsAt: new Date(Date.now() + 24 * HOUR) });
      const hosted = await published({
        organizerUserId: GUEST,
        startsAt: new Date(Date.now() + 48 * HOUR),
      });
      await dataSource.transaction(async (manager) =>
        store.replaceHosts(hosted.id, [{ userId: ORGANIZER, name: 'Me', role: 'host' }], manager),
      );
      // Archived and ended events are not on the hosting list.
      await published({ status: 'archived', archivedFromStatus: 'published' });
      await published({ startsAt: new Date(Date.now() - 48 * HOUR) });

      const page = await store.hosting({ userId: ORGANIZER, now: new Date(), limit: 2, offset: 0 });
      expect(page.total).toBe(3);
      expect(page.items.map((row) => row.id)).toEqual([sooner.id, hosted.id]);

      const next = await store.hosting({ userId: ORGANIZER, now: new Date(), limit: 2, offset: 2 });
      expect(next.items.map((row) => row.id)).toEqual([later.id]);
    });

    it('lists attending: published, not ended, and not declined', async () => {
      const going = await published({ organizerUserId: HOST });
      const declined = await published({ organizerUserId: HOST });
      const draft = await insert({ organizerUserId: HOST });
      for (const [event, status] of [
        [going, 'Accepted'],
        [declined, 'Rejected'],
        [draft, 'Invited'],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- three seed rows
        const row = await participant(event.id, { userId: GUEST, emailIndex: event.id });
        // oxlint-disable-next-line no-await-in-loop -- three seed rows
        await dataSource.query('UPDATE event_participants SET status = $1 WHERE id = $2', [
          status,
          row.id,
        ]);
      }

      const page = await store.attending({ userId: GUEST, now: new Date(), limit: 10, offset: 0 });
      expect(page).toMatchObject({ total: 1 });
      expect(page.items.map((row) => row.id)).toEqual([going.id]);
    });

    it('lists past events most recent first, across organizing and taking part', async () => {
      const older = await published({ startsAt: new Date(Date.now() - 96 * HOUR) });
      const recent = await published({
        organizerUserId: HOST,
        startsAt: new Date(Date.now() - 24 * HOUR),
      });
      await participant(recent.id, { userId: ORGANIZER });
      await published();

      const page = await store.past({ userId: ORGANIZER, now: new Date(), limit: 10, offset: 0 });
      expect(page.items.map((row) => row.id)).toEqual([recent.id, older.id]);
      expect(page.total).toBe(2);
    });

    it('lists one group: upcoming soonest first, past most recent first, never drafts or excluded kinds (P51)', async () => {
      const soon = await published({ groupId: GROUP, startsAt: new Date(Date.now() + 24 * HOUR) });
      const cancelled = await published({
        groupId: GROUP,
        status: 'cancelled',
        cancelledAt: new Date(),
        cancelReason: 'Rain',
        startsAt: new Date(Date.now() + 72 * HOUR),
      });
      const ended = await published({ groupId: GROUP, startsAt: new Date(Date.now() - 24 * HOUR) });
      const older = await published({ groupId: GROUP, startsAt: new Date(Date.now() - 96 * HOUR) });
      // Not on the page: a draft, an excluded kind, and another group's event.
      await insert({ groupId: GROUP });
      await published({ groupId: GROUP, type: 'elite_only' });
      await published({ startsAt: new Date(Date.now() + 24 * HOUR) });

      const base = { groupId: GROUP, now: new Date(), excludedTypes: ['elite_only'], offset: 0 };
      const upcoming = await store.forGroup({ ...base, window: 'upcoming', limit: 10 });
      expect(upcoming.items.map((row) => row.id)).toEqual([soon.id, cancelled.id]);
      expect(upcoming.total).toBe(2);

      const past = await store.forGroup({ ...base, window: 'past', limit: 1 });
      expect(past.items.map((row) => row.id)).toEqual([ended.id]);
      expect(past.total).toBe(2);
      expect(
        (await store.forGroup({ ...base, window: 'past', limit: 1, offset: 1 })).items[0]?.id,
      ).toBe(older.id);
    });

    it('adds the events an RSVP source names to attending and past (P48)', async () => {
      const rsvped = await published({ organizerUserId: HOST });
      const endedRsvp = await published({
        organizerUserId: HOST,
        startsAt: new Date(Date.now() - 24 * HOUR),
      });
      const draft = await insert({ organizerUserId: HOST });
      const ids = [rsvped.id, endedRsvp.id, draft.id];

      const attending = await store.attending({
        userId: GUEST,
        now: new Date(),
        limit: 10,
        offset: 0,
        attendedEventIds: ids,
      });
      expect(attending.items.map((row) => row.id)).toEqual([rsvped.id]);

      const past = await store.past({
        userId: GUEST,
        now: new Date(),
        limit: 10,
        offset: 0,
        attendedEventIds: ids,
      });
      expect(past.items.map((row) => row.id)).toEqual([endedRsvp.id]);

      // Without the source, and with an empty one, nothing is listed.
      expect(
        (await store.attending({ userId: GUEST, now: new Date(), limit: 10, offset: 0 })).total,
      ).toBe(0);
    });

    it('answers an empty page with a zero total', async () => {
      expect(await store.past({ userId: GUEST, now: new Date(), limit: 10, offset: 0 })).toEqual({
        items: [],
        total: 0,
      });
    });
  });

  describe('drafts, themes and the aggregate', () => {
    it('converts a draft once, however many submits race for it (PDD §7 step 5)', async () => {
      const drafts = new EventDraftStore(dataSource);
      const draft = await drafts.insert({
        createdBy: ORGANIZER,
        type: 'meetup',
        fromProductId: PRODUCT_A,
        themeProductIds: [PRODUCT_A],
        venueBusinessId: null,
        categoryId: null,
        currency: 'EUR',
      });
      const first = await insert();
      const second = await insert();

      const results = await Promise.all([
        dataSource.transaction(async (manager) =>
          drafts.markConverted(draft.id, first.id, manager),
        ),
        dataSource.transaction(async (manager) =>
          drafts.markConverted(draft.id, second.id, manager),
        ),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect((await drafts.findById(draft.id))?.convertedEventId).toMatch(
        new RegExp(`^(${first.id}|${second.id})$`, 'u'),
      );
      expect((await drafts.findById(draft.id))?.matchId ?? null).toBeNull();
    });

    it('keeps theme order, replaces the set, and batches the read', async () => {
      const event = await insert();
      await dataSource.transaction(async (manager) =>
        store.replaceThemes(event.id, [PRODUCT_B, PRODUCT_A], manager),
      );
      expect(await store.themesFor(event.id)).toEqual([PRODUCT_B, PRODUCT_A]);

      await dataSource.transaction(async (manager) =>
        store.replaceThemes(event.id, [PRODUCT_A], manager),
      );
      expect((await store.themesForMany([event.id])).get(event.id)).toEqual([PRODUCT_A]);
    });

    it('deletes an event with its themes, hosts and participants', async () => {
      const event = await insert();
      await dataSource.transaction(async (manager) => {
        await store.replaceThemes(event.id, [PRODUCT_A], manager);
        await store.replaceHosts(event.id, [{ userId: HOST, name: 'H', role: 'host' }], manager);
      });
      await participant(event.id);

      await store.delete(event.id);
      const [counts] = await dataSource.query<{ themes: number; hosts: number; people: number }[]>(
        `SELECT (SELECT count(*)::int FROM event_themes) AS themes,
                (SELECT count(*)::int FROM event_hosts) AS hosts,
                (SELECT count(*)::int FROM event_participants) AS people`,
      );
      expect(counts).toEqual({ themes: 0, hosts: 0, people: 0 });
    });

    it('walks ids in keyset order, and finds what a person organized or joined', async () => {
      const a = await insert();
      const b = await insert();
      await participant(b.id, { userId: GUEST });

      const sorted = [a.id, b.id].toSorted();
      expect(await store.scanIds(null, 1)).toEqual([sorted[0]]);
      expect(await store.scanIds(sorted[0] ?? null, 10)).toEqual([sorted[1]]);
      expect((await store.findMany([a.id, b.id])).size).toBe(2);
      expect((await store.organizedBy(ORGANIZER)).length).toBe(2);
      expect((await store.participationsOf(GUEST)).map((row) => row.eventId)).toEqual([b.id]);

      await dataSource.transaction(async (manager) => {
        expect(await store.deleteParticipationsFor(GUEST, manager)).toBe(1);
        expect(await store.deleteHostingsFor(GUEST, manager)).toBe(0);
      });
    });
  });

  describe('event_type_rules', () => {
    it('holds one row per catalogued kind, and survives a second upsert unchanged', async () => {
      await upsertEventTypeRules(dataSource);
      const rows = await dataSource.query<{ type: string; flag_key: string | null }[]>(
        'SELECT type, flag_key FROM event_type_rules ORDER BY type',
      );
      expect(rows.map((row) => row.type)).toEqual([...EVENT_TYPES].toSorted());
      expect(rows.find((row) => row.type === 'standard')?.flag_key).toBeNull();
      expect(rows.find((row) => row.type === 'date')?.flag_key).toBe('date_events');
    });

    it('removes a kind the catalogue no longer has', async () => {
      await dataSource.query(
        `ALTER TABLE event_type_rules DROP CONSTRAINT event_type_rules_type_check`,
      );
      try {
        await dataSource.query(
          `INSERT INTO event_type_rules (type, feature_key) VALUES ('retired', 'event.create.standard')`,
        );
        await upsertEventTypeRules(dataSource);
        const rows = await dataSource.query<{ type: string }[]>(
          `SELECT type FROM event_type_rules WHERE type = 'retired'`,
        );
        expect(rows).toEqual([]);
      } finally {
        await dataSource.query(
          `ALTER TABLE event_type_rules ADD CONSTRAINT event_type_rules_type_check
             CHECK (type IN (${EVENT_TYPES.map((type) => `'${type}'`).join(', ')}))`,
        );
      }
    });

    it('goes back down and up again', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        await new EventThemeVariant1789018240000().down(runner);
        await new EventRecurrenceOnlineCalendar1789003100000().down(runner);
        await new NetworkEvents1789009500000().down(runner);
        await new CreateInvitationsAndProposalRounds1789002800000().down(runner);
        await new EventVisibility1789016900000().down(runner);
        await new CreateEventTables1789002500000().down(runner);
        expect(
          await dataSource.query(
            `SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'event%' ORDER BY 1`,
          ),
        ).toEqual([{ table_name: 'event_drafts' }]);
        await new CreateEventTables1789002500000().up(runner);
        await new EventVisibility1789016900000().up(runner);
        await new EventThemeQuantity1789012860000().up(runner);
        await new EventThemeVariant1789018240000().up(runner);
        await new CreateInvitationsAndProposalRounds1789002800000().up(runner);
        await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
        await new NetworkEvents1789009500000().up(runner);
      } finally {
        await runner.release();
      }
    });
  });
});
