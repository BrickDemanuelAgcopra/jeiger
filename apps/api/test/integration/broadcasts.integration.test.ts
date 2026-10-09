/**
 * Organizer broadcasts against a real PostgreSQL (P88a · TASK-088a; ADR-112).
 *
 * What a fake cannot prove:
 *
 * 1. **The throttle under concurrency.** Ten sends to one group at once, with
 *    `broadcast.subject_limit` at three: the assertion is the invariant —
 *    exactly three rows exist and every refusal is the throttle's — not a
 *    claim about the scheduler (P57). A mutation check removed the advisory
 *    locks and watched this fail.
 * 2. **The migration's CHECKs**, each constructed in the state it refuses.
 * 3. **The recipients table** is what makes a redelivered page harmless.
 * 4. **Tracking reads the inbox** by the broadcast's own deep link, so a
 *    retried page's fresh notification id cannot lose the count.
 * 5. **`AUTH-6`**: erasing a sender removes what they sent and its recipient
 *    rows; erasing a recipient removes only their own.
 */

import { DataSource, QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateOrganizerBroadcasts1789007700000 } from '../../src/migrations/1789007700000-CreateOrganizerBroadcasts.js';
import { BroadcastSegments1789009800000 } from '../../src/migrations/1789009800000-BroadcastSegments.js';
import { BroadcastAudienceRegistry } from '../../src/modules/notification/broadcasts/broadcast-audience.registry.js';
import { BroadcastService } from '../../src/modules/notification/broadcasts/broadcast.service.js';
import {
  BroadcastStore,
  type NewBroadcast,
} from '../../src/modules/notification/broadcasts/broadcast.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 20,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const GROUP = 'bbbbbbbb-0000-4000-8000-0000000b0001';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-0000000b0000';
const person = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MEMBERS = [1, 2, 3, 4, 5].map(person);

const NOW = new Date('2026-09-24T12:00:00.000Z');

async function sqlState(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError) {
      return (error.driverError as { constraint?: string; code?: string }).constraint ?? 'error';
    }
    throw error;
  }
}

describe('organizer broadcasts', () => {
  let dataSource: DataSource;
  let store: BroadcastStore;
  let service: BroadcastService;
  const triggers: { recipients: { userId: string }[]; idempotencyKey?: string }[] = [];

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      // `inbox_items`, which tracking reads.
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateOrganizerBroadcasts1789007700000().up(runner);
      // P100e: the campaign columns the store now writes.
      await new BroadcastSegments1789009800000().up(runner);
    } finally {
      await runner.release();
    }
    store = new BroadcastStore(dataSource);

    const registry = new BroadcastAudienceRegistry();
    registry.register({
      subjectType: 'group',
      exportColumns: [],
      describe: async () => ({ name: 'Trail Runners' }),
      mayBroadcast: async (userId) => userId === ORGANIZER,
      count: async () => MEMBERS.length,
      page: async (_id, _audience, cursor, limit) => {
        const rest = MEMBERS.filter((id) => cursor === null || id > cursor);
        const userIds = rest.slice(0, limit);
        return { userIds, nextCursor: userIds.length < limit ? null : (userIds.at(-1) ?? null) };
      },
      among: async (_id, userIds) => new Set(userIds.filter((id) => MEMBERS.includes(id))),
      exportCells: async () => new Map(),
    });
    const limits: Record<string, unknown> = {
      'broadcast.subject_limit': { max: 3, windowHours: 24 },
      'broadcast.sender_limit': { max: 100, windowHours: 24 },
      'broadcast.page_size': 2,
      'broadcast.title_max_length': 120,
      'broadcast.body_max_length': 5000,
    };
    service = new BroadcastService(
      store,
      registry,
      { isOn: async () => true } as never,
      { get: async (key: string) => limits[key] } as never,
      {
        trigger: async (trigger: (typeof triggers)[number]) => {
          triggers.push(trigger);
          return { notificationId: crypto.randomUUID(), enqueued: 1 };
        },
      } as never,
      { add: async () => undefined } as never,
    );
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE organizer_broadcasts CASCADE');
    await dataSource.query('TRUNCATE inbox_items');
    triggers.length = 0;
  });

  const send = (at: Date = NOW) =>
    service.send(
      { userId: ORGANIZER, entitlement: {} },
      {
        subjectType: 'group',
        subjectId: GROUP,
        audience: { kind: 'members' },
        title: 'Saturday run',
        body: 'Gate at nine.',
      },
      at,
    );

  const row = (overrides: Partial<NewBroadcast> = {}): NewBroadcast => ({
    subjectType: 'group',
    subjectId: GROUP,
    subjectName: 'Trail Runners',
    senderUserId: ORGANIZER,
    senderName: 'Olu',
    audienceKind: 'members',
    customUserIds: null,
    segmentId: null,
    segmentRules: null,
    title: 'Saturday run',
    body: 'Gate at nine.',
    targetedCount: 5,
    ...overrides,
  });

  describe('the throttle', () => {
    it('lets exactly subject_limit.max of ten concurrent sends through', async () => {
      const results = await Promise.allSettled(Array.from({ length: 10 }, async () => send()));
      const [count] = await dataSource.query<{ n: number }[]>(
        'SELECT count(*)::int AS n FROM organizer_broadcasts',
      );
      expect(count?.n).toBe(3);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect((result.reason as { reason?: string }).reason).toBe('throttled');
        }
      }
    });

    it('counts from the rows, so a send outside the window no longer counts', async () => {
      await dataSource.transaction(async (manager) => {
        for (const hoursAgo of [30, 26, 25]) {
          // oxlint-disable-next-line no-await-in-loop -- three rows
          await store.insert(row(), new Date(NOW.getTime() - hoursAgo * 3_600_000), manager);
        }
      });
      await expect(send()).resolves.toMatchObject({ status: 'queued' });
    });
  });

  describe('the fan-out', () => {
    it('records each recipient once however often a page runs, and finishes', async () => {
      const sent = await send();
      const first = await service.fanOutPage({ broadcastId: sent.id, cursor: null, page: 0 }, NOW);
      await service.fanOutPage({ broadcastId: sent.id, cursor: null, page: 0 }, NOW);
      let next = first.next;
      while (next !== null) {
        // oxlint-disable-next-line no-await-in-loop -- pages are sequential
        next = (await service.fanOutPage(next, NOW)).next;
      }
      const recipients = await dataSource.query<{ user_id: string }[]>(
        'SELECT user_id FROM organizer_broadcast_recipients ORDER BY user_id',
      );
      expect(recipients.map((r) => r.user_id)).toEqual(MEMBERS);
      const [finished] = await dataSource.query<{ status: string; completed_at: Date | null }[]>(
        'SELECT status, completed_at FROM organizer_broadcasts WHERE id = $1',
        [sent.id],
      );
      expect(finished?.status).toBe('sent');
      expect(finished?.completed_at).not.toBeNull();
      // Completing is once: a second finish matches nothing.
      expect(await store.complete(sent.id, 'failed', NOW)).toBe(false);
    });

    it('tracks the inbox by the broadcast’s own link, and the opens by the recipient’s read', async () => {
      const sent = await send();
      let job: { broadcastId: string; cursor: string | null; page: number } | null = {
        broadcastId: sent.id,
        cursor: null,
        page: 0,
      };
      while (job !== null) {
        // oxlint-disable-next-line no-await-in-loop -- pages are sequential
        job = (await service.fanOutPage(job, NOW)).next;
      }
      // Two in-app copies arrive, one of them read; a third account's copy of
      // some other broadcast must not count.
      const link = `https://jeiger.com/broadcasts/${sent.id}`;
      await dataSource.query(
        `INSERT INTO inbox_items (user_id, template_key, category, title, body, link_web, notification_id, read_at)
         VALUES ($1, 'events.organizer_broadcast', 'events', 't', 'b', $3, gen_random_uuid(), now()),
                ($2, 'events.organizer_broadcast', 'events', 't', 'b', $3, gen_random_uuid(), NULL),
                ($2, 'events.organizer_broadcast', 'events', 't', 'b',
                 'https://jeiger.com/broadcasts/00000000-0000-4000-8000-000000000000', gen_random_uuid(), now())`,
        [MEMBERS[0], MEMBERS[1], link],
      );
      await service.received({ userId: MEMBERS[2] as string, entitlement: {} }, sent.id, NOW);
      await service.received({ userId: MEMBERS[2] as string, entitlement: {} }, sent.id, NOW);

      const view = await service.detail({ userId: ORGANIZER, entitlement: {} }, sent.id);
      expect(view.tracking).toEqual({
        targeted: 5,
        notified: 5,
        inboxDelivered: 2,
        inboxRead: 1,
        opened: 1,
      });
    });
  });

  describe('the migration', () => {
    const insert = (columns: string, values: string) =>
      sqlState(async () =>
        dataSource.query(`INSERT INTO organizer_broadcasts (${columns}) VALUES (${values})`),
      );
    const base =
      'subject_type, subject_id, subject_name, sender_user_id, sender_name, audience_kind, title, body, targeted_count';
    const values = (subjectType: string, audience: string, title = 't') =>
      `'${subjectType}', '${GROUP}', 'n', '${ORGANIZER}', 's', '${audience}', '${title}', 'b', 1`;

    it('holds its invariants', async () => {
      expect(await insert(base, values('group', 'members'))).toBe('');
      // `network` became a subject at P100b (q690); a kind nothing catalogues is still refused.
      expect(await insert(base, values('network', 'members'))).toBe('');
      expect(await insert(base, values('planet', 'members'))).toBe(
        'organizer_broadcasts_subject_type_check',
      );
      expect(await insert(base, values('group', 'everyone'))).toBe(
        'organizer_broadcasts_audience_kind_check',
      );
      // A custom segment names people, and only a custom segment does.
      expect(await insert(base, values('group', 'custom'))).toBe(
        'organizer_broadcasts_custom_check',
      );
      expect(
        await insert(`${base}, custom_user_ids`, `${values('group', 'members')}, '{}'::uuid[]`),
      ).toBe('organizer_broadcasts_custom_check');
      expect(await insert(base, values('group', 'members', ''))).toBe(
        'organizer_broadcasts_copy_check',
      );
      // Finished exactly when it has a completion instant.
      expect(await insert(`${base}, status`, `${values('group', 'members')}, 'sent'`)).toBe(
        'organizer_broadcasts_completed_check',
      );
      expect(await insert(`${base}, completed_at`, `${values('group', 'members')}, now()`)).toBe(
        'organizer_broadcasts_completed_check',
      );
    });
  });

  describe('AUTH-6', () => {
    it('erases what a sender sent, and only a recipient’s own rows', async () => {
      const sent = await send();
      const other = await dataSource.transaction(async (manager) =>
        store.insert(row({ senderUserId: MEMBERS[4] as string }), NOW, manager),
      );
      await dataSource.transaction(async (manager) => {
        await store.addRecipients(
          sent.id,
          [MEMBERS[0] as string, MEMBERS[1] as string],
          0,
          manager,
        );
        await store.addRecipients(other.id, [MEMBERS[0] as string, ORGANIZER], 0, manager);
      });

      expect(await dataSource.transaction(async (m) => store.erase(MEMBERS[0] as string, m))).toBe(
        2,
      );
      expect((await store.receivedBy(MEMBERS[0] as string)).length).toBe(0);
      expect(await store.isRecipient(sent.id, MEMBERS[1] as string)).toBe(true);

      expect(await dataSource.transaction(async (m) => store.erase(ORGANIZER, m))).toBe(2);
      expect(await store.findById(sent.id)).toBeUndefined();
      // The organizer's copy of somebody else's broadcast went too; that broadcast stays.
      expect(await store.findById(other.id)).toBeDefined();
      expect(await store.isRecipient(sent.id, MEMBERS[1] as string)).toBe(false);
    });
  });
});
