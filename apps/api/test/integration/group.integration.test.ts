/**
 * Groups against a real PostgreSQL (`GRP-1`, `GRP-2`, `GRP-3`).
 *
 * Everything here is something a fake cannot prove. The unit specs cover the
 * rules; this covers the *schema* and the SQL, which is where the other half of
 * every invariant lives.
 *
 * 1. **The migration's own seven properties.** A constraint either refuses or
 *    it does not, and only PostgreSQL can say. The two that matter most are
 *    `NOT (visibility = 'public' AND privacy_locked)` — the database half of
 *    §10's permanent privacy change, the one that would let a bug in the
 *    service make a private group's member list public — and the unique slug
 *    over *every* row including `deleted`, which is what stops a two-year-old
 *    link starting to point at strangers.
 * 2. **`bumpMemberCount`'s `GREATEST(0, …)`**, which is arithmetic in one
 *    statement and exactly the sort of SQL that reads correct and is not.
 * 3. **`countOwned`'s status filter**, which is the `groups.max` limit's
 *    denominator — and therefore the difference between a plan that sells three
 *    groups and one that sells three attempts.
 * 4. **`duplicateCandidates`' trigram query**, whose `%` operator has no
 *    equivalent in a fake at all.
 * 5. **`scanIds`' keyset walk**, whose stability is what stops the reindex's
 *    stale sweep deleting live documents.
 *
 * The schema is built once and rows are truncated between tests, the
 * arrangement `products.integration.test.ts` explains.
 */

import { DataSource, type QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GROUP_HIDDEN_SECTIONS } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateGroupTables1789002400000 } from '../../src/migrations/1789002400000-CreateGroupTables.js';
import { CreateGroupBranding1789006305000 } from '../../src/migrations/1789006305000-CreateGroupBranding.js';
import { GroupStore } from '../../src/modules/group/group.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-000000000001';
const MEMBER = 'aaaaaaaa-0000-4000-8000-000000000002';
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000003';
const COUNTRY = 'cccccccc-0000-4000-8000-00000000000a';
const CITY = 'cccccccc-0000-4000-8000-00000000000c';

/** The message of a constraint violation, or `''` when the write succeeded. */
async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    return (error as QueryFailedError).message;
  }
}

/** P88a: an account id that sorts by `n`. */
const person = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('groups', () => {
  let dataSource: DataSource;
  let store: GroupStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');

    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateGroupTables1789002400000().up(runner);
      // P82 · `PAGE-1`: `GroupRow` declares `logo_media_id` and `website_url`.
      await new CreateGroupBranding1789006305000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  beforeEach(async () => {
    await dataSource.query('TRUNCATE groups CASCADE');
    await dataSource.query('DELETE FROM locations');
    // A city needs a parent (`locations_root_check`), so the country goes first.
    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code) VALUES ($1, 'country', 'Germany', 'germany', 'DE')`,
      [COUNTRY],
    );
    await dataSource.query(
      `INSERT INTO locations (id, kind, parent_id, name, slug) VALUES ($1, 'city', $2, 'Berlin', 'berlin')`,
      [CITY, COUNTRY],
    );
    store = new GroupStore(dataSource);
  });

  const seed = async (overrides: Record<string, unknown> = {}) =>
    store.insert({
      slug: (overrides['slug'] as string) ?? 'tuesday-bakers',
      name: (overrides['name'] as string) ?? 'Tuesday Bakers',
      currency: 'EUR',
      createdBy: ORGANIZER,
      primaryOrganizerId: ORGANIZER,
      status: 'approved',
      ...overrides,
    } as never);

  /*
   * ------------------------------------------- the migration's own properties
   */

  describe('the schema refuses what the module must never write', () => {
    it('keeps a slug unique across every row, deleted ones included', async () => {
      // Property 1. Handing `/groups/tuesday-bakers` to somebody else is how a
      // link in a two-year-old email quietly starts pointing at strangers.
      await seed({ status: 'deleted' });
      expect(await refusal(() => seed())).toMatch(/groups_slug_unique/u);
    });

    it('refuses a public group that has been privacy-locked', async () => {
      // Property 2, and the one that matters most: this is the database half of
      // §10's permanent privacy change.
      expect(await refusal(() => seed({ visibility: 'public', privacyLocked: true }))).toMatch(
        /groups_privacy_lock_check/u,
      );

      // Private and locked is the legitimate state.
      expect(await refusal(() => seed({ visibility: 'private', privacyLocked: true }))).toBe('');
    });

    it('refuses a hide option nobody renders', async () => {
      // Property 3. A setting that silently does nothing is worse than a
      // rejected write.
      expect(await refusal(() => seed({ hiddenSections: ['everything'] as never }))).toMatch(
        /groups_hidden_sections_check/u,
      );

      expect(
        await refusal(() => seed({ hiddenSections: [...GROUP_HIDDEN_SECTIONS] as never })),
      ).toBe('');
    });

    it('refuses a status, visibility or membership policy outside the catalogue', async () => {
      expect(await refusal(() => seed({ status: 'archived' as never }))).toMatch(
        /groups_status_check/u,
      );
      expect(await refusal(() => seed({ visibility: 'unlisted' as never }))).toMatch(
        /groups_visibility_check/u,
      );
      expect(await refusal(() => seed({ membershipPolicy: 'invite' as never }))).toMatch(
        /groups_membership_policy_check/u,
      );
    });

    it('refuses a currency that is not ISO-4217-shaped and a negative member count', async () => {
      expect(await refusal(() => seed({ currency: 'euro' }))).toMatch(/groups_currency_check/u);
      expect(await refusal(() => seed({ memberCount: -1 }))).toMatch(/groups_member_count_check/u);
    });

    it('refuses a group that is its own duplicate', async () => {
      const group = await seed();
      expect(
        await refusal(() =>
          dataSource.query('UPDATE groups SET duplicate_of_id = id WHERE id = $1', [group.id]),
        ),
      ).toMatch(/groups_duplicate_self_check/u);
    });

    it('keeps one question per position per group, and cascades on delete', async () => {
      // Property 4.
      const group = await seed();
      await dataSource.transaction(async (manager) => {
        await store.setQuestions(
          group.id,
          [
            { prompt: 'Why?', required: true },
            { prompt: 'How?', required: false },
          ],
          manager,
        );
      });

      expect(
        await refusal(() =>
          dataSource.query(
            `INSERT INTO group_membership_questions (group_id, position, prompt) VALUES ($1, 0, 'Clash')`,
            [group.id],
          ),
        ),
      ).toMatch(/group_questions_group_position_unique/u);

      await dataSource.query('DELETE FROM groups WHERE id = $1', [group.id]);
      const [{ count }] = (await dataSource.query(
        'SELECT count(*)::int AS count FROM group_membership_questions',
      )) as [{ count: number }];
      expect(count).toBe(0);
    });

    it('keeps one standing per person per group', async () => {
      // Property 5. Rejoining updates the row; a ban is the row.
      const group = await seed();
      await dataSource.transaction(async (manager) => {
        await store.upsertMember({ groupId: group.id, userId: MEMBER, status: 'active' }, manager);
      });

      expect(
        await refusal(() =>
          dataSource.query(
            `INSERT INTO group_members (group_id, user_id, status) VALUES ($1, $2, 'pending')`,
            [group.id, MEMBER],
          ),
        ),
      ).toMatch(/group_members_group_user_unique/u);
    });

    it('refuses a member status outside the catalogue', async () => {
      const group = await seed();
      expect(
        await refusal(() =>
          dataSource.query(
            `INSERT INTO group_members (group_id, user_id, status) VALUES ($1, $2, 'lurking')`,
            [group.id, MEMBER],
          ),
        ),
      ).toMatch(/group_members_status_check/u);
    });

    it('holds no foreign key to `users`, so an erasure controls its own order', async () => {
      // `ErasureService` deletes PostgreSQL last, deliberately. A `REFERENCES
      // users` would make that the database's decision instead.
      const group = await seed({ primaryOrganizerId: OTHER, createdBy: OTHER });
      await dataSource.transaction(async (manager) => {
        await store.upsertMember({ groupId: group.id, userId: OTHER, status: 'active' }, manager);
      });

      // No `users` row for `OTHER` exists at all, and both writes succeeded.
      const [{ count }] = (await dataSource.query(
        'SELECT count(*)::int AS count FROM group_members',
      )) as [{ count: number }];
      expect(count).toBe(1);
    });
  });

  /*
   * ------------------------------------------------------------ the store's SQL
   */

  describe('member_count is moved by SQL, never read-modify-written', () => {
    it('clamps at zero rather than aborting the transaction', async () => {
      // The column has a non-negative CHECK, and a redelivered decrement must
      // not take the row below zero and fail a transaction that is otherwise
      // correct. Losing a count is recoverable; failing a leave is not.
      const group = await seed({ memberCount: 1 });

      await store.bumpMemberCount(group.id, -1);
      await store.bumpMemberCount(group.id, -1);

      expect((await store.findById(group.id))?.memberCount).toBe(0);
    });

    it('adds and subtracts against the row rather than against a read value', async () => {
      const group = await seed({ memberCount: 0 });
      await Promise.all([
        store.bumpMemberCount(group.id, 1),
        store.bumpMemberCount(group.id, 1),
        store.bumpMemberCount(group.id, 1),
      ]);

      // Three concurrent increments are three. A read-modify-write would lose
      // two of them.
      expect((await store.findById(group.id))?.memberCount).toBe(3);
    });
  });

  describe('countOwned is the `groups.max` denominator', () => {
    it('counts pending, approved, closed and suspended and nothing else', async () => {
      // A pending group counts, or the limit is bypassed by creating ten and
      // waiting. A rejected or deleted one does not: a plan sells how many
      // groups somebody may *have*.
      for (const [index, status] of [
        'pending',
        'approved',
        'closed',
        'suspended',
        'rejected',
        'deleted',
      ].entries()) {
        // oxlint-disable-next-line no-await-in-loop -- ordered inserts, six rows
        await seed({ slug: `g-${index}`, status });
      }

      expect(await store.countOwned(ORGANIZER)).toBe(4);
      expect(await store.countOwned(OTHER)).toBe(0);
    });
  });

  describe('duplicateCandidates (feature map §10)', () => {
    it('finds a trigram-similar name and leaves an unrelated one alone', async () => {
      await seed({ slug: 'berlin-bouldering', name: 'Berlin Bouldering', locationId: CITY });
      await seed({ slug: 'book-club', name: 'Kreuzberg Book Club', locationId: CITY });

      const found = await store.duplicateCandidates('Berlin Bouldering Club', 10);
      expect(found.map((row) => row.name)).toEqual(['Berlin Bouldering']);
      expect(found[0]?.locationId).toBe(CITY);
    });

    it('excludes a rejected or deleted group — neither is one anybody duplicates', async () => {
      await seed({ slug: 'a', name: 'Berlin Bouldering', status: 'rejected' });
      await seed({ slug: 'b', name: 'Berlin Bouldering', status: 'deleted' });

      expect(await store.duplicateCandidates('Berlin Bouldering', 10)).toEqual([]);
    });

    it('excludes the group being edited, which is never its own duplicate', async () => {
      const group = await seed({ slug: 'berlin-bouldering', name: 'Berlin Bouldering' });
      expect(await store.duplicateCandidates('Berlin Bouldering', 10, group.id)).toEqual([]);
    });

    it('honours the ceiling, so one common name cannot score against the table', async () => {
      for (const index of [0, 1, 2, 3, 4]) {
        // oxlint-disable-next-line no-await-in-loop -- ordered inserts
        await seed({ slug: `book-club-${index}`, name: 'Book Club' });
      }
      expect(await store.duplicateCandidates('Book Club', 2)).toHaveLength(2);
    });
  });

  describe('scanIds walks by primary key, which is stable under inserts', () => {
    it('pages through everything exactly once and then stops', async () => {
      const ids = [];
      for (const index of [0, 1, 2, 3, 4]) {
        // oxlint-disable-next-line no-await-in-loop -- ordered inserts
        ids.push((await seed({ slug: `g-${index}` })).id);
      }

      const walked: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a keyset walk is sequential by definition
        const batch: string[] = await store.scanIds(cursor, 2);
        walked.push(...batch);
        if (batch.length < 2) break;
        cursor = batch.at(-1) ?? null;
      }

      // A walk that revisited or skipped rows would make the reindex's stale
      // sweep delete live documents.
      expect(walked.toSorted()).toEqual(ids.toSorted());
      expect(new Set(walked).size).toBe(walked.length);
    });
  });

  describe('the two queues, as partial indexes', () => {
    it('lists what is waiting for the §10 approval queue', async () => {
      await seed({ slug: 'p1', status: 'pending' });
      await seed({ slug: 'p2', status: 'pending' });
      await seed({ slug: 'live', status: 'approved' });

      const page = await store.list({ statuses: ['pending'], limit: 10, offset: 0 });
      expect(page.total).toBe(2);
      // Oldest first: a queue is worked in the order it arrived.
      expect(page.items[0]?.slug).toBe('p1');
    });

    it('lists the per-group join queue and the whole directory separately', async () => {
      const group = await seed();
      await dataSource.transaction(async (manager) => {
        await store.upsertMember({ groupId: group.id, userId: MEMBER, status: 'pending' }, manager);
        await store.upsertMember({ groupId: group.id, userId: OTHER, status: 'active' }, manager);
      });

      expect(
        (await store.members({ groupId: group.id, statuses: ['pending'], limit: 10, offset: 0 }))
          .total,
      ).toBe(1);
      expect((await store.members({ groupId: group.id, limit: 10, offset: 0 })).total).toBe(2);
    });

    it('searches the admin list by name and by slug', async () => {
      await seed({ slug: 'tuesday-bakers', name: 'Tuesday Bakers' });
      await seed({ slug: 'book-club', name: 'Kreuzberg Book Club' });

      expect((await store.list({ query: 'bakers', limit: 10, offset: 0 })).total).toBe(1);
      expect((await store.list({ query: 'book-club', limit: 10, offset: 0 })).total).toBe(1);
    });
  });

  describe('membership writes', () => {
    it('updates the existing row rather than adding one, so a ban is not shed', async () => {
      const group = await seed();
      await dataSource.transaction(async (manager) => {
        await store.upsertMember({ groupId: group.id, userId: MEMBER, status: 'banned' }, manager);
        await store.upsertMember({ groupId: group.id, userId: MEMBER, status: 'left' }, manager);
      });

      const rows = await store.membershipsOf(MEMBER);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe('left');
    });

    it('stores the join answers as JSON on the membership', async () => {
      const group = await seed();
      await dataSource.transaction(async (manager) => {
        await store.upsertMember(
          {
            groupId: group.id,
            userId: MEMBER,
            status: 'pending',
            answers: { q1: 'Because bread' },
          },
          manager,
        );
      });

      expect((await store.member(group.id, MEMBER))?.answers).toEqual({ q1: 'Because bread' });
    });

    it('deletes every membership for an erased account and says which groups', async () => {
      const first = await seed({ slug: 'a' });
      const second = await seed({ slug: 'b' });
      await dataSource.transaction(async (manager) => {
        await store.upsertMember({ groupId: first.id, userId: MEMBER, status: 'active' }, manager);
        await store.upsertMember({ groupId: second.id, userId: MEMBER, status: 'left' }, manager);
        await store.upsertMember({ groupId: first.id, userId: OTHER, status: 'active' }, manager);
      });

      const removed = await dataSource.transaction(async (manager) =>
        store.deleteMembershipsFor(MEMBER, manager),
      );

      expect(removed.toSorted()).toEqual([first.id, second.id].toSorted());
      // Somebody else's membership of the same group is untouched.
      expect(await store.member(first.id, OTHER)).toBeDefined();
    });

    it('replaces the whole question set, giving every question a new id', async () => {
      const group = await seed();
      const first = await dataSource.transaction(async (manager) =>
        store.setQuestions(group.id, [{ prompt: 'Why?', required: true }], manager),
      );
      const second = await dataSource.transaction(async (manager) =>
        store.setQuestions(group.id, [{ prompt: 'How?', required: false }], manager),
      );

      expect(await store.questionsFor(group.id)).toHaveLength(1);
      expect(second[0]?.id).not.toBe(first[0]?.id);
    });

    it('empties the set when given nothing', async () => {
      const group = await seed();
      await dataSource.transaction(async (manager) =>
        store.setQuestions(group.id, [{ prompt: 'Why?', required: true }], manager),
      );
      await dataSource.transaction(async (manager) => store.setQuestions(group.id, [], manager));

      expect(await store.questionsFor(group.id)).toEqual([]);
    });
  });

  describe('lookups', () => {
    it('finds a group by its custom URL as well as by its id', async () => {
      const group = await seed({ slug: 'tuesday-bakers' });
      expect((await store.findBySlug('tuesday-bakers'))?.id).toBe(group.id);
      expect((await store.findById(group.id))?.slug).toBe('tuesday-bakers');
      expect(await store.findBySlug('nobody')).toBeUndefined();
    });

    it('batches a page of groups for the indexer', async () => {
      const first = await seed({ slug: 'a' });
      const second = await seed({ slug: 'b' });

      const found = await store.findMany([first.id, second.id, ORGANIZER]);
      expect([...found.keys()].toSorted()).toEqual([first.id, second.id].toSorted());
    });

    it('reports a slug as free for the group that already holds it', async () => {
      // So a rename can keep its own URL.
      const group = await seed({ slug: 'tuesday-bakers' });
      expect(await store.slugTaken('tuesday-bakers')).toBe(true);
      expect(await store.slugTaken('tuesday-bakers', group.id)).toBe(false);
    });

    it('lists the groups one account runs', async () => {
      await seed({ slug: 'a' });
      await seed({ slug: 'b', primaryOrganizerId: OTHER });

      expect(await store.ownedBy(ORGANIZER)).toHaveLength(1);
    });
  });

  /*
   * P88a · `NOT-1`: the reads `GroupBroadcastAudience` pages a broadcast's
   * `members` audience with. The predicate is the claim — active members
   * only — so every other status is constructed and must be left out.
   */
  describe('the broadcast audience reads', () => {
    it('counts, pages by account id and matches active members only', async () => {
      const group = await seed();
      const other = await seed({ slug: 'another' });
      const statuses = ['active', 'active', 'pending', 'left', 'removed', 'banned', 'active'];
      for (const [index, status] of statuses.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- a handful of rows
        await dataSource.query(
          `INSERT INTO group_members (group_id, user_id, status, custom_title, joined_at)
           VALUES ($1, $2, $3, $4, now())`,
          [group.id, person(index + 1), status, index === 0 ? 'Captain' : null],
        );
      }
      // An active member of a different group is nobody's business here.
      await dataSource.query(
        `INSERT INTO group_members (group_id, user_id, status) VALUES ($1, $2, 'active')`,
        [other.id, person(99)],
      );

      const active = [person(1), person(2), person(7)];
      expect(await store.activeMemberCount(group.id)).toBe(3);
      expect(await store.activeMemberPage(group.id, null, 2)).toEqual(active.slice(0, 2));
      expect(await store.activeMemberPage(group.id, person(2), 2)).toEqual([person(7)]);
      expect(await store.activeMemberPage(group.id, person(7), 2)).toEqual([]);

      const among = await store.activeMembersAmong(group.id, [person(1), person(3), person(99)]);
      expect(among.map((row) => row.userId)).toEqual([person(1)]);
      expect(among[0]?.customTitle).toBe('Captain');
      expect(among[0]?.joinedAt).toBeInstanceOf(Date);
      expect(await store.activeMembersAmong(group.id, [])).toEqual([]);
    });
  });
});
