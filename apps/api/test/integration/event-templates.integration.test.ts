/**
 * Event templates against a real PostgreSQL (P87b · `EVT-10`).
 *
 * The unit spec covers the rules over a fake store; this covers what a fake can
 * only imitate — the schema and the SQL:
 *
 * 1. **`events.type` can no longer be `template`.** The migration drops and
 *    re-adds `events_type_check` from `CREATABLE_EVENT_TYPES`, and this is what
 *    says the re-add really happened: a catalogue narrowed without a migration
 *    would leave the wide rule in place and nothing else would notice (P75).
 *    Every kind that *is* creatable still is.
 * 2. **A template cannot produce a template**, and cannot be nameless.
 * 3. **A version is immutable and numbered from one**: `UNIQUE (template_id,
 *    version)` and `CHECK (version >= 1)`.
 * 4. **`bumpVersion` is a sequence under the row lock.** Two concurrent saves
 *    against one template end at version 3 with two distinct bodies — not both
 *    at 2 with one lost. And it returns the **number**, not `[rows, affected]`,
 *    which is what the CTE is for (P50).
 * 5. **An application names a version that exists**, by composite foreign key,
 *    and one event comes from one application.
 * 6. **The cascades**: deleting a template takes its versions and its
 *    applications; deleting the event takes the application and leaves the
 *    template; erasing the owner takes the lot (`AUTH-6`).
 * 7. **`versionOf` parses**, so a body an older build wrote that no longer
 *    matches the schema reads as absent rather than as a half-filled blueprint.
 * 8. **The migration goes back down**, and `events_type_check` is wide again.
 */

import { DataSource, QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CREATABLE_EVENT_TYPES, eventTemplateContent } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateInvitationsAndProposalRounds1789002800000 } from '../../src/migrations/1789002800000-CreateInvitationsAndProposalRounds.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { CreateEventTemplates1789007400000 } from '../../src/migrations/1789007400000-CreateEventTemplates.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { EventTemplateStore } from '../../src/modules/event/templates/event-template.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000002';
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

describe('event templates', () => {
  let dataSource: DataSource;
  let store: EventTemplateStore;
  let events: EventStore;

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
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateInvitationsAndProposalRounds1789002800000().up(runner);
      await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
      await new SuggestADate1789004600000().up(runner);
      await new CreateEventTemplates1789007400000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  beforeEach(async () => {
    await dataSource.query('TRUNCATE events, event_templates CASCADE');
    store = new EventTemplateStore(dataSource);
    events = new EventStore(dataSource);
  });

  const template = async (
    overrides: { name?: string; producesType?: 'standard' | 'meetup' } = {},
  ) =>
    dataSource.transaction(async (manager) =>
      store.insert(
        {
          ownerUserId: OWNER,
          name: overrides.name ?? 'Quiz night',
          producesType: overrides.producesType ?? 'standard',
        },
        eventTemplateContent({ title: 'Quiz night' }),
        manager,
      ),
    );

  const event = async () =>
    dataSource.transaction(async (manager) =>
      events.insert(
        {
          type: 'standard',
          currency: 'EUR',
          organizerUserId: OWNER,
          createdBy: OWNER,
          title: 'Quiz night',
          startsAt: new Date(Date.now() + 48 * HOUR),
        },
        manager,
      ),
    );

  describe('a template is not an event (property 2)', () => {
    it('refuses `template` as an events row', async () => {
      expect(
        await refusal(async () =>
          dataSource.query(
            `INSERT INTO events (type, status, state, currency, organizer_user_id)
             VALUES ('template', 'draft', 'Draft', 'EUR', $1)`,
            [OWNER],
          ),
        ),
      ).toContain('events_type_check');
    });

    it.each(CREATABLE_EVENT_TYPES)('still accepts %s', async (type) => {
      expect(
        await refusal(async () =>
          dataSource.query(
            `INSERT INTO events (type, status, state, currency, organizer_user_id)
             VALUES ($1, 'draft', 'Draft', 'EUR', $2)`,
            [type, OWNER],
          ),
        ),
      ).toBe('');
    });
  });

  describe('the template row (properties 1 and 5)', () => {
    it('refuses a template that produces a template', async () => {
      expect(
        await refusal(async () =>
          dataSource.query(
            `INSERT INTO event_templates (owner_user_id, name, produces_type)
             VALUES ($1, 'Meta', 'template')`,
            [OWNER],
          ),
        ),
      ).toContain('event_templates_type_check');
    });

    it('refuses a blank name', async () => {
      expect(
        await refusal(async () =>
          dataSource.query(
            `INSERT INTO event_templates (owner_user_id, name, produces_type)
             VALUES ($1, '   ', 'standard')`,
            [OWNER],
          ),
        ),
      ).toContain('event_templates_name_check');
    });

    it('lets one account repeat a name, which is its own business', async () => {
      await template({ name: 'Quiz night' });
      expect(await refusal(async () => template({ name: 'Quiz night' }))).toBe('');
    });
  });

  describe('versions (properties 3 and 4)', () => {
    it('starts at one and keeps the body', async () => {
      const row = await template();
      expect(row.version).toBe(1);
      expect(await store.versionOf(row.id, 1)).toMatchObject({ title: 'Quiz night' });
    });

    it('refuses a second row at the same version', async () => {
      const row = await template();
      expect(
        await refusal(async () =>
          dataSource.query(
            `INSERT INTO event_template_versions (template_id, version, content)
             VALUES ($1, 1, '{}'::jsonb)`,
            [row.id],
          ),
        ),
      ).toContain('event_template_versions_unique');
    });

    it('refuses version zero', async () => {
      const row = await template();
      expect(
        await refusal(async () =>
          dataSource.query(
            `INSERT INTO event_template_versions (template_id, version, content)
             VALUES ($1, 0, '{}'::jsonb)`,
            [row.id],
          ),
        ),
      ).toContain('event_template_versions_version_check');
    });

    it('returns the number, not [rows, affected]', async () => {
      // P50's rule. Through `manager.query`, the bare `UPDATE … RETURNING` hands
      // back a pair; the CTE is what makes this a plain integer.
      const row = await template();
      const next = await dataSource.transaction(async (manager) =>
        store.bumpVersion(row.id, manager),
      );
      expect(next).toBe(2);
    });

    it('allocates distinct numbers to two concurrent saves', async () => {
      /*
       * The claim the lock exists for: two browser tabs saving at once get 2
       * and 3, not both 2 with one body lost. `lock` takes `FOR UPDATE` on the
       * parent and the bump runs under it.
       */
      const row = await template();

      const save = async (title: string): Promise<number> =>
        dataSource.transaction(async (manager) => {
          await store.lock(row.id, manager);
          const version = await store.bumpVersion(row.id, manager);
          await store.insertVersion(
            row.id,
            version,
            eventTemplateContent({ title }),
            OWNER,
            manager,
          );
          return version;
        });

      const [first, second] = await Promise.all([save('Two'), save('Three')]);
      expect([first, second].toSorted()).toEqual([2, 3]);

      const versions = await store.versionsOf(row.id);
      expect(versions.map((entry) => entry.version)).toEqual([3, 2, 1]);
      expect(new Set(versions.map((entry) => entry.content.title)).size).toBe(3);
      expect((await store.findById(row.id))?.version).toBe(3);
    });

    it('reads a page of bodies in one query, and drops what no longer parses', async () => {
      // The list route's read. A template whose current body is unreadable is
      // simply absent from the map, which the service renders as empty.
      const first = await template({ name: 'One' });
      const second = await template({ name: 'Two' });
      await dataSource.query(
        `UPDATE event_template_versions SET content = '{"nope": 1}'::jsonb WHERE template_id = $1`,
        [second.id],
      );

      const bodies = await store.currentVersionsOf([first, second]);
      expect([...bodies.keys()]).toEqual([first.id]);
      expect(bodies.get(first.id)).toMatchObject({ title: 'Quiz night' });
      expect(await store.currentVersionsOf([])).toEqual(new Map());
    });

    it('reads a body that no longer parses as absent', async () => {
      // Property 7. An older build's shape must not apply half-filled.
      const row = await template();
      await dataSource.query(
        `UPDATE event_template_versions SET content = '{"nope": 1}'::jsonb
          WHERE template_id = $1 AND version = 1`,
        [row.id],
      );
      expect(await store.versionOf(row.id, 1)).toBeUndefined();
      expect(await store.versionsOf(row.id)).toEqual([]);
    });
  });

  describe('applications (properties 4 and 6)', () => {
    it('refuses a version that does not exist', async () => {
      const row = await template();
      const created = await event();
      expect(
        await refusal(async () =>
          dataSource.transaction(async (manager) =>
            store.recordApplication(
              { templateId: row.id, version: 9, eventId: created.id, appliedBy: OWNER },
              manager,
            ),
          ),
        ),
      ).toContain('event_template_applications_version_fk');
    });

    it('records one application per event', async () => {
      const row = await template();
      const created = await event();
      const record = async () =>
        dataSource.transaction(async (manager) =>
          store.recordApplication(
            { templateId: row.id, version: 1, eventId: created.id, appliedBy: OWNER },
            manager,
          ),
        );

      await record();
      expect(await refusal(record)).toContain('event_template_applications_event_unique');
      expect((await store.appliedCounts([row.id])).get(row.id)).toBe(1);
    });

    it('loses the application with the event and keeps the template', async () => {
      const row = await template();
      const created = await event();
      await dataSource.transaction(async (manager) =>
        store.recordApplication(
          { templateId: row.id, version: 1, eventId: created.id, appliedBy: OWNER },
          manager,
        ),
      );

      await dataSource.query('DELETE FROM events WHERE id = $1', [created.id]);

      expect(await store.findById(row.id)).toBeDefined();
      expect((await store.appliedCounts([row.id])).get(row.id)).toBeUndefined();
    });

    it('takes the versions and the applications with the template', async () => {
      const row = await template();
      const created = await event();
      await dataSource.transaction(async (manager) =>
        store.recordApplication(
          { templateId: row.id, version: 1, eventId: created.id, appliedBy: OWNER },
          manager,
        ),
      );

      await store.delete(row.id);

      expect(await store.versionsOf(row.id)).toEqual([]);
      const applications = (await dataSource.query(
        'SELECT count(*)::int AS n FROM event_template_applications',
      )) as { n: number }[];
      expect(applications[0]?.n).toBe(0);
      // The event it produced is untouched: it is an ordinary event.
      expect(await events.findById(created.id)).toBeDefined();
    });

    it('takes one owner’s templates and leaves everybody else’s (AUTH-6)', async () => {
      const mine = await template();
      const theirs = await dataSource.transaction(async (manager) =>
        store.insert(
          { ownerUserId: OTHER, name: 'Theirs', producesType: 'meetup' },
          eventTemplateContent({}),
          manager,
        ),
      );

      const removed = await dataSource.transaction(async (manager) =>
        store.deleteForOwner(OWNER, manager),
      );

      expect(removed).toBe(1);
      expect(await store.findById(mine.id)).toBeUndefined();
      expect(await store.findById(theirs.id)).toBeDefined();
    });
  });

  describe('the migration goes back down (property 8)', () => {
    it('drops the tables and widens events_type_check again', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        await new CreateEventTemplates1789007400000().down(runner);

        const tables = (await runner.query(
          `SELECT count(*)::int AS n FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name LIKE 'event_template%'`,
        )) as { n: number }[];
        expect(tables[0]?.n).toBe(0);

        // The reversal is what makes this a migration rather than a one-way trip.
        expect(
          await refusal(async () =>
            runner.query(
              `INSERT INTO events (type, status, state, currency, organizer_user_id)
               VALUES ('template', 'draft', 'Draft', 'EUR', $1)`,
              [OWNER],
            ),
          ),
        ).toBe('');

        await runner.query(`DELETE FROM events WHERE type = 'template'`);
        await new CreateEventTemplates1789007400000().up(runner);
      } finally {
        await runner.release();
      }
    }, 60_000);
  });
});
