/* oxlint-disable no-await-in-loop -- migrations run in order, and fixtures are written one at a time. */
/**
 * Saved segments and campaigns against PostgreSQL (P100e · TASK-100e;
 * ADR-140). The acceptance criterion: **segment resolution — each rule and
 * their conjunction against fixtures; a segment over a network resolves across
 * its groups once.**
 *
 * Every migration is applied (the P89 rule), because one resolution reads four
 * modules' tables: `group_members` and `network_groups` (group), `rsvps` and
 * `event_waitlist_entries` (rsvp), `profile_field_values` (profile), and the
 * segment and campaign rows (notification). The real resolvers, the real
 * network and group sources and the real stores run; only RBAC, the flags, the
 * config, the event facts and the notification engine are stand-ins.
 *
 * The fixture, one network N of groups A and B (C has left it):
 *
 * | who | memberships                       | facts |
 * |-----|-----------------------------------|-------|
 * | p1  | A (100 days), **B (5 days)**      | public interest chess |
 * | p2  | A (10 days)                       | public interest hiking |
 * | p3  | B (3 days)                        | checked in at B 20 days ago; public hiking, chess |
 * | p4  | A (200 days)                      | checked in at A 10 days ago; Going to A's event; hiking **hidden** |
 * | p5  | A — **left**                      | checked in at A 5 days ago |
 * | p6  | C (C left the network)            | |
 * | p7  | A (50 days)                       | checked in at C's event; in A's event's queue |
 * | p8  | B (1 day)                         | Maybe to A's event |
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { AdminSegmentListSchema, type SegmentRule } from '@jeiger/contracts';
import { DataSource, QueryFailedError, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type { EventRsvpsPort } from '../../src/modules/event/rsvps/event-rsvps.port.js';
import { GroupBroadcastAudience } from '../../src/modules/group/broadcasts/group-broadcast-audience.js';
import { GroupStore } from '../../src/modules/group/group.store.js';
import { NetworkBroadcastAudience } from '../../src/modules/group/networks/network-broadcast-audience.js';
import { NetworkStore } from '../../src/modules/group/networks/network.store.js';
import { GroupSegmentRules } from '../../src/modules/group/segments/group-segment-rules.js';
import { BroadcastAudienceRegistry } from '../../src/modules/notification/broadcasts/broadcast-audience.registry.js';
import { BroadcastDataRightsContributor } from '../../src/modules/notification/broadcasts/broadcast-data-rights.contributor.js';
import { BroadcastService } from '../../src/modules/notification/broadcasts/broadcast.service.js';
import { BroadcastStore } from '../../src/modules/notification/broadcasts/broadcast.store.js';
import {
  SegmentRuleRegistry,
  type SegmentScope,
} from '../../src/modules/notification/broadcasts/segments/segment-rule.registry.js';
import { SegmentService } from '../../src/modules/notification/broadcasts/segments/segment.service.js';
import { SegmentStore } from '../../src/modules/notification/broadcasts/segments/segment.store.js';
import { ProfileSegmentRules } from '../../src/modules/profile/directory/profile-segment-rules.js';
import { insertProfileFieldDefaults } from '../../src/modules/profile/seed/profile-field-defaults.js';
import { RsvpSegmentRules } from '../../src/modules/rsvp/contributors/rsvp-segment-rules.js';
import { RsvpStore } from '../../src/modules/rsvp/rsvp.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const ORGANIZER = '99999999-5555-4000-8000-000000000001';
const NOW = new Date('2026-10-01T12:00:00.000Z');
const DAY = 86_400_000;
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * DAY);

/** People whose ids sort in their number's order, so pages are predictable. */
const p = (n: number): string => `00000000-5555-4000-8000-${String(n).padStart(12, '0')}`;

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

async function constraintOf(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError) {
      return (error.driverError as { constraint?: string }).constraint ?? 'error';
    }
    throw error;
  }
}

let dataSource: DataSource;
let rules: SegmentRuleRegistry;
let segments: SegmentService;
let broadcasts: BroadcastService;
let segmentStore: SegmentStore;
const triggered: string[][] = [];

const N = randomUUID();
const A = randomUUID();
const B = randomUUID();
const C = randomUUID();
const EVENT_A = randomUUID();
const EVENT_B = randomUUID();
const EVENT_C = randomUUID();
const EVENT_GROUP = new Map<string, string>([
  [EVENT_A, A],
  [EVENT_B, B],
  [EVENT_C, C],
]);

const actor = { userId: ORGANIZER, entitlement: {} };

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
  const runner = dataSource.createQueryRunner();
  try {
    for (const migration of await allMigrations()) await migration.up(runner);
  } finally {
    await runner.release();
  }
  await insertProfileFieldDefaults(dataSource.manager);

  /* ---------------------------------------------------------- fixtures */

  await dataSource.query(
    `INSERT INTO networks (id, slug, name, status, owner_user_id, created_by, decided_at)
     VALUES ($1, 'harbour', 'Harbour Clubs', 'approved', $2, $2, $3)`,
    [N, ORGANIZER, daysAgo(300)],
  );
  for (const groupId of [A, B, C]) {
    await dataSource.query(
      `INSERT INTO groups (id, slug, name, currency, status, primary_organizer_id)
       VALUES ($1, $2, $3, 'USD', 'approved', $4)`,
      [groupId, `g-${groupId.slice(0, 8)}`, `Group ${groupId.slice(0, 8)}`, ORGANIZER],
    );
  }
  for (const [groupId, status, ended] of [
    [A, 'active', null],
    [B, 'active', null],
    [C, 'removed', daysAgo(30)],
  ] as const) {
    await dataSource.query(
      `INSERT INTO network_groups (network_id, group_id, status, joined_at, ended_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [N, groupId, status, daysAgo(300), ended],
    );
  }
  for (const [groupId, userId, status, joined] of [
    [A, p(1), 'active', 100],
    [B, p(1), 'active', 5],
    [A, p(2), 'active', 10],
    [B, p(3), 'active', 3],
    [A, p(4), 'active', 200],
    [A, p(5), 'left', 5],
    [C, p(6), 'active', 2],
    [A, p(7), 'active', 50],
    [B, p(8), 'active', 1],
  ] as const) {
    await dataSource.query(
      `INSERT INTO group_members (group_id, user_id, status, joined_at, updated_at)
       VALUES ($1, $2, $3, $4, $4)`,
      [groupId, userId, status, daysAgo(joined)],
    );
  }
  // RSVPs carry their event's group; no `events` row is read by the rules.
  for (const [eventId, userId, status, checkedInDaysAgo] of [
    [EVENT_B, p(3), 'going', 20],
    [EVENT_A, p(4), 'going', 10],
    [EVENT_A, p(5), 'going', 5],
    [EVENT_C, p(7), 'going', 2],
    [EVENT_A, p(8), 'maybe', null],
    [EVENT_A, p(2), 'not_going', null],
  ] as const) {
    await dataSource.query(
      `INSERT INTO rsvps (event_id, user_id, status, group_id, first_going_at,
                          attendance, attendance_at, attendance_method)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        eventId,
        userId,
        status,
        EVENT_GROUP.get(eventId),
        status === 'going' ? daysAgo(40) : null,
        checkedInDaysAgo === null ? null : 'checked_in',
        checkedInDaysAgo === null ? null : daysAgo(checkedInDaysAgo),
        checkedInDaysAgo === null ? null : 'manual',
      ],
    );
  }
  await dataSource.query(
    `INSERT INTO event_waitlist_entries (event_id, group_id, user_id, status) VALUES ($1, $2, $3, 'waiting')`,
    [EVENT_A, A, p(7)],
  );
  const interests = (
    await dataSource.query<{ id: string }[]>(
      `SELECT id FROM profile_fields WHERE key = 'interests'`,
    )
  )[0]?.id;
  if (interests === undefined) throw new Error('no interests field');
  for (const [userId, keys, visibility] of [
    [p(1), ['chess'], 'public'],
    [p(2), ['hiking'], 'public'],
    [p(3), ['hiking', 'chess'], 'public'],
    [p(4), ['hiking'], 'hidden'],
  ] as const) {
    await dataSource.query(
      `INSERT INTO users (id, status, email_index, email_encrypted) VALUES ($1, 'active', $2, '\\x00'::bytea)`,
      [userId, userId.replaceAll('-', '').padEnd(64, '0')],
    );
    await dataSource.query(`INSERT INTO profiles (user_id, display_name) VALUES ($1, $2)`, [
      userId,
      `Person ${userId.slice(-1)}`,
    ]);
    await dataSource.query(
      `INSERT INTO profile_field_values (user_id, field_id, value_json, visibility)
       VALUES ($1, $2, $3::jsonb, $4)`,
      [userId, interests, JSON.stringify(keys), visibility],
    );
  }

  /* ------------------------------------------------------------ wiring */

  const rbac = { can: async (userId: string) => userId === ORGANIZER } as never;
  const events: EventRsvpsPort = {
    factsFor: async (eventId) => {
      const groupId = EVENT_GROUP.get(eventId);
      return groupId === undefined ? undefined : ({ eventId, groupId } as never);
    },
    visibleTo: async () => undefined,
    roleOf: async () => 'none',
  };
  const audiences = new BroadcastAudienceRegistry();
  new NetworkBroadcastAudience(audiences, new NetworkStore(dataSource), rbac).onModuleInit();
  new GroupBroadcastAudience(audiences, new GroupStore(dataSource), rbac).onModuleInit();
  rules = new SegmentRuleRegistry();
  new GroupSegmentRules(rules, new GroupStore(dataSource)).onModuleInit();
  new RsvpSegmentRules(rules, new RsvpStore(dataSource), events).onModuleInit();
  new ProfileSegmentRules(rules, dataSource).onModuleInit();

  const flags = { isOn: async () => true } as never;
  const config = {
    get: async (key: string) =>
      ({
        'broadcast.segments_max_per_subject': 50,
        'broadcast.subject_limit': { max: 100, windowHours: 24 },
        'broadcast.sender_limit': { max: 100, windowHours: 24 },
        'broadcast.page_size': 2,
        'broadcast.title_max_length': 120,
        'broadcast.body_max_length': 5_000,
      })[key],
  } as never;
  segmentStore = new SegmentStore(dataSource);
  segments = new SegmentService(segmentStore, audiences, rules, flags, config);
  broadcasts = new BroadcastService(
    new BroadcastStore(dataSource),
    audiences,
    flags,
    config,
    {
      trigger: async (trigger: { recipients: { userId: string }[] }) => {
        triggered.push(trigger.recipients.map((recipient) => recipient.userId));
        return { notificationId: randomUUID(), enqueued: 1 };
      },
    } as never,
    { add: async () => undefined } as never,
    undefined,
    segments,
  );
}, 240_000);

afterAll(async () => {
  await dataSource?.destroy();
});

const NETWORK_SCOPE = (): SegmentScope => ({
  subjectType: 'network',
  subjectId: N,
  groupIds: [A, B].toSorted(),
});

/** The network's members as its broadcast source pages them, every page. */
async function networkMembers(): Promise<string[]> {
  return new NetworkStore(dataSource).audiencePage(N, null, 1_000);
}

async function resolve(rulesToApply: SegmentRule[]): Promise<string[]> {
  return segments.matching('network', N, rulesToApply, await networkMembers(), NOW);
}

describe('the population and the scope', () => {
  it('a network’s members are each person once, across its groups, and nobody from a group that left', async () => {
    expect(await networkMembers()).toEqual([p(1), p(2), p(3), p(4), p(7), p(8)]);
  });

  it('a network’s segment is asked within its active, approved groups', async () => {
    expect([...(await new NetworkStore(dataSource).audienceGroupIds(N))].toSorted()).toEqual(
      NETWORK_SCOPE().groupIds,
    );
  });
});

describe('each rule against the fixture', () => {
  it('`group` — members of any of the picked groups, a person in two of them once', async () => {
    expect(await resolve([{ kind: 'group', groupIds: [B] }])).toEqual([p(1), p(3), p(8)]);
    expect(await resolve([{ kind: 'group', groupIds: [A, B] }])).toEqual(await networkMembers());
    // C has left the network: picking it reaches nobody, not its members.
    expect(await resolve([{ kind: 'group', groupIds: [C] }])).toEqual([]);
  });

  it('`joined_within` — the first membership in the network, so p1 (A, 100 days) is not new', async () => {
    expect(await resolve([{ kind: 'joined_within', days: 30 }])).toEqual([p(2), p(3), p(8)]);
    expect(await resolve([{ kind: 'joined_within', days: 2 }])).toEqual([p(8)]);
  });

  it('`attended` — checked in at the network’s groups’ events in the window, not at a departed group’s', async () => {
    expect(await resolve([{ kind: 'attended', withinDays: 30 }])).toEqual([p(3), p(4)]);
    expect(await resolve([{ kind: 'attended', withinDays: 15 }])).toEqual([p(4)]);
  });

  it('`rsvp_status` — one event’s answers, and its live queue', async () => {
    const rule = (statuses: ('going' | 'maybe' | 'not_going' | 'waitlist')[]): SegmentRule => ({
      kind: 'rsvp_status',
      eventId: EVENT_A,
      statuses,
    });
    expect(await resolve([rule(['going'])])).toEqual([p(4)]);
    expect(await resolve([rule(['maybe', 'waitlist'])])).toEqual([p(7), p(8)]);
    expect(await resolve([rule(['not_going'])])).toEqual([p(2)]);
  });

  it('`topics` — public interests only: p4’s hidden one does not match', async () => {
    expect(await resolve([{ kind: 'topics', interests: ['hiking'] }])).toEqual([p(2), p(3)]);
    expect(await resolve([{ kind: 'topics', interests: ['chess', 'sailing'] }])).toEqual([
      p(1),
      p(3),
    ]);
  });
});

describe('the conjunction', () => {
  it('narrows rule by rule to the people every rule names', async () => {
    const newHikers: SegmentRule[] = [
      { kind: 'joined_within', days: 30 },
      { kind: 'topics', interests: ['hiking'] },
    ];
    expect(await resolve(newHikers)).toEqual([p(2), p(3)]);
    expect(await resolve([...newHikers, { kind: 'attended', withinDays: 30 }])).toEqual([p(3)]);
    expect(
      await resolve([
        ...newHikers,
        { kind: 'attended', withinDays: 30 },
        { kind: 'group', groupIds: [A] },
      ]),
    ).toEqual([]);
  });

  it('counts a saved network segment over every page, each person once', async () => {
    const segment = await segments.create(
      actor,
      {
        subjectType: 'network',
        subjectId: N,
        name: 'Everyone in A or B',
        rules: [{ kind: 'group', groupIds: [A, B] }],
      },
      NOW,
    );
    // p1 is in both groups and is counted once: six people, not seven.
    expect(await segments.countSaved(actor, segment.id, NOW)).toEqual({ count: 6, population: 6 });
    await segments.delete(actor, segment.id);
  });

  it('a group’s segment is asked within the group alone', async () => {
    const count = await segments.countDraft(
      actor,
      { subjectType: 'group', subjectId: A, rules: [{ kind: 'attended', withinDays: 30 }] },
      NOW,
    );
    // A's active members are p1, p2, p4 and p7; p3 checked in at B, p5 left.
    expect(count).toEqual({ count: 1, population: 4 });
  });
});

describe('saving against the owners', () => {
  it('refuses a group that is not the network’s, and an event that is not the subject’s', async () => {
    const error = await segments
      .create(
        actor,
        {
          subjectType: 'network',
          subjectId: N,
          name: 'Outside',
          rules: [
            { kind: 'group', groupIds: [C] },
            { kind: 'rsvp_status', eventId: EVENT_C, statuses: ['going'] },
          ],
        },
        NOW,
      )
      .catch((caught: unknown) => caught);
    expect((error as { details?: unknown }).details).toEqual({
      fieldErrors: [
        expect.objectContaining({ field: 'rules.0.groupIds', code: 'not_in_network' }),
        expect.objectContaining({ field: 'rules.1.eventId', code: 'not_subjects_event' }),
      ],
    });
  });

  it('keeps one name per subject whatever its case, and lets another subject use it', async () => {
    const first = await segments.create(
      actor,
      {
        subjectType: 'network',
        subjectId: N,
        name: 'Regulars',
        rules: [{ kind: 'attended', withinDays: 30 }],
      },
      NOW,
    );
    const again = await segments
      .create(
        actor,
        {
          subjectType: 'network',
          subjectId: N,
          name: 'REGULARS',
          rules: [{ kind: 'attended', withinDays: 30 }],
        },
        NOW,
      )
      .catch((caught: unknown) => caught);
    expect((again as { details?: unknown }).details).toEqual({
      fieldErrors: [expect.objectContaining({ field: 'name', code: 'taken' })],
    });
    const elsewhere = await segments.create(
      actor,
      {
        subjectType: 'group',
        subjectId: A,
        name: 'Regulars',
        rules: [{ kind: 'attended', withinDays: 30 }],
      },
      NOW,
    );
    expect(elsewhere.name).toBe('Regulars');
    await segments.delete(actor, first.id);
    await segments.delete(actor, elsewhere.id);
  });
});

/** A day of September 2026, for rows whose order is their creation. */
function septemberDay(day: number): Date {
  return new Date(Date.UTC(2026, 8, day));
}

describe('the Super Admin’s list (P100g)', () => {
  it('pages every subject newest first, ties broken by id, filtered by type and subject', async () => {
    const rule: SegmentRule[] = [{ kind: 'attended', withinDays: 30 }];
    const made = [
      await segments.create(
        actor,
        { subjectType: 'network', subjectId: N, name: 'L1', rules: rule },
        septemberDay(1),
      ),
      await segments.create(
        actor,
        { subjectType: 'group', subjectId: A, name: 'L2', rules: rule },
        septemberDay(2),
      ),
      await segments.create(
        actor,
        { subjectType: 'network', subjectId: N, name: 'L3', rules: rule },
        septemberDay(2),
      ),
    ];
    try {
      // Two on the same instant: the later id first, as `(created_at, id) DESC` orders them.
      const sameDay = made.slice(1).toSorted((a, b) => b.id.localeCompare(a.id));
      const expected = [...sameDay, made[0]].map((view) => view?.id);

      const seen: string[] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = await segments.adminList({ cursor, limit: 1 });
        expect(AdminSegmentListSchema.safeParse(page).success).toBe(true);
        seen.push(...page.items.map((view) => view.id));
        if (page.nextCursor === null) break;
        cursor = page.nextCursor;
      }
      expect(seen.filter((id) => expected.includes(id))).toEqual(expected);

      const networkOnly = await segments.adminList({ subjectType: 'network', limit: 100 });
      expect(networkOnly.items.every((view) => view.subjectType === 'network')).toBe(true);
      expect(networkOnly.items.map((view) => view.name)).toEqual(
        expect.arrayContaining(['L1', 'L3']),
      );
      const groupA = await segments.adminList({ subjectId: A, limit: 100 });
      expect(groupA.items.map((view) => view.name)).toEqual(['L2']);
    } finally {
      for (const view of made) await segments.delete(actor, view.id);
    }
  });
});

describe('a campaign', () => {
  it('fans out to the segment once each, from its frozen rules, and survives the segment’s deletion', async () => {
    const segment = await segments.create(
      actor,
      {
        subjectType: 'network',
        subjectId: N,
        name: 'New hikers',
        rules: [
          { kind: 'joined_within', days: 30 },
          { kind: 'topics', interests: ['hiking'] },
        ],
      },
      NOW,
    );
    const sent = await broadcasts.send(
      actor,
      {
        subjectType: 'network',
        subjectId: N,
        audience: { kind: 'segment', segmentId: segment.id },
        title: 'Saturday hike',
        body: 'Meet at the harbour.',
      },
      NOW,
    );
    expect(sent.tracking.targeted).toBe(2);
    const [row] = await dataSource.query<{ segment_id: string; segment_rules: unknown }[]>(
      `SELECT segment_id, segment_rules FROM organizer_broadcasts WHERE id = $1`,
      [sent.id],
    );
    expect(row).toEqual({ segment_id: segment.id, segment_rules: segment.rules });

    // Changed after the send: the campaign keeps the rules it was sent with.
    await segments.update(actor, segment.id, { rules: [{ kind: 'group', groupIds: [A, B] }] }, NOW);

    triggered.length = 0;
    let job: { broadcastId: string; cursor: string | null; page: number } | null = {
      broadcastId: sent.id,
      cursor: null,
      page: 0,
    };
    while (job !== null) job = (await broadcasts.fanOutPage(job, NOW)).next;
    const recipients = await dataSource.query<{ user_id: string }[]>(
      `SELECT user_id FROM organizer_broadcast_recipients WHERE broadcast_id = $1 ORDER BY user_id`,
      [sent.id],
    );
    expect(recipients.map((recipient) => recipient.user_id)).toEqual([p(2), p(3)]);
    expect(triggered.flat().toSorted()).toEqual([p(2), p(3)]);

    await segments.delete(actor, segment.id);
    const [after] = await dataSource.query<{ segment_id: string | null; segment_rules: unknown }[]>(
      `SELECT segment_id, segment_rules FROM organizer_broadcasts WHERE id = $1`,
      [sent.id],
    );
    expect(after).toEqual({ segment_id: null, segment_rules: segment.rules });
  });

  it('a campaign row carries rules exactly when it is one (the CHECKs)', async () => {
    const insert = (kind: string, rulesJson: string | null) =>
      constraintOf(async () =>
        dataSource.query(
          `INSERT INTO organizer_broadcasts (subject_type, subject_id, subject_name, sender_user_id,
             sender_name, audience_kind, segment_rules, title, body, targeted_count)
           VALUES ('network', $1, 'N', $2, 'O', $3, $4::jsonb, 'T', 'B', 1)`,
          [N, ORGANIZER, kind, rulesJson],
        ),
      );
    expect(await insert('segment', null)).toBe('organizer_broadcasts_segment_check');
    expect(await insert('members', '[]')).toBe('organizer_broadcasts_segment_check');
    expect(await insert('cohort', null)).toBe('organizer_broadcasts_audience_kind_check');
    expect(await insert('segment', '[{"kind":"attended","withinDays":1}]')).toBe('');
    expect(
      await constraintOf(async () =>
        dataSource.query(
          `INSERT INTO broadcast_segments (subject_type, subject_id, name, rules_json)
           VALUES ('event', $1, 'X', '[{}]'::jsonb)`,
          [N],
        ),
      ),
    ).toBe('broadcast_segments_subject_type_check');
    expect(
      await constraintOf(async () =>
        dataSource.query(
          `INSERT INTO broadcast_segments (subject_type, subject_id, name, rules_json)
           VALUES ('group', $1, 'X', '[]'::jsonb)`,
          [N],
        ),
      ),
    ).toBe('broadcast_segments_rules_check');
  });
});

describe('AUTH-6', () => {
  it('erasing the author keeps the segment and forgets who saved it', async () => {
    const author = '99999999-5555-4000-8000-000000000002';
    const segment = await segments.create(
      { userId: ORGANIZER, entitlement: {} },
      {
        subjectType: 'group',
        subjectId: B,
        name: 'Kept',
        rules: [{ kind: 'joined_within', days: 7 }],
      },
      NOW,
    );
    await dataSource.query(`UPDATE broadcast_segments SET created_by = $2 WHERE id = $1`, [
      segment.id,
      author,
    ]);
    const contributor = new BroadcastDataRightsContributor(
      { register: () => undefined } as never,
      new BroadcastStore(dataSource),
      segmentStore,
    );
    expect((await contributor.exportFor(author)).segmentsSaved).toEqual([
      expect.objectContaining({ id: segment.id, name: 'Kept' }),
    ]);
    await contributor.erase(author);
    const [row] = await dataSource.query<{ created_by: string | null; updated_by: string }[]>(
      `SELECT created_by, updated_by FROM broadcast_segments WHERE id = $1`,
      [segment.id],
    );
    expect(row).toEqual({ created_by: null, updated_by: ORGANIZER });
  });
});
