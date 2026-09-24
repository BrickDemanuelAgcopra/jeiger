/**
 * The two modules that answer for their own data (`AUTH-6`).
 *
 * The point of the registry is that `modules/identity` runs the erasure and the
 * export while knowing nothing about `inbox_items` or `profiles`. What has to
 * be checked *here*, module by module, is that each contributor actually
 * removes and returns everything it owns — because the identity side cannot
 * notice if one of them quietly stops.
 *
 * Two behaviours are worth more than the row counts:
 *
 *  - `notification_log_by_id` is partitioned by send, not by recipient, so it
 *    can only be erased by reading the ids out of the other table first. A
 *    contributor that skipped that step would leave rows naming the erased
 *    account in a table nobody would think to look in.
 *  - `suppression_list` is deliberately *not* erased. Its rows are facts about
 *    an address — a bounce, a complaint — and deleting one would resume mailing
 *    somebody who asked to stop.
 */

import { describe, expect, it, vi } from 'vitest';

import { NotificationExportSectionSchema, ProfileExportSectionSchema } from '@jeiger/contracts';

import { DataRightsRegistry } from '../../../src/infra/data-rights/data-rights.registry.js';
import { NotificationDataRightsContributor } from '../../../src/modules/notification/notification-data-rights.contributor.js';
import { ProfileDataRightsContributor } from '../../../src/modules/profile/profile-data-rights.contributor.js';

const USER = '11111111-2222-4333-8444-555555555555';

/** The three statements the notification contributor issues, in order. */
class FakeCassandra {
  readonly statements: { cql: string; params: readonly unknown[] }[] = [];
  notificationIds: string[] = ['send-1', 'send-1', 'send-2'];

  for() {
    return {
      rows: async (cql: string, params: readonly unknown[]) => {
        this.statements.push({ cql, params });
        return this.notificationIds.map((id) => ({
          get: (column: string) => (column === 'notification_id' ? id : null),
        }));
      },
      execute: async (cql: string, params: readonly unknown[]) => {
        this.statements.push({ cql, params });
        return {};
      },
    };
  }
}

const buildNotification = (rows: { inbox: unknown[]; preferences: unknown[] }) => {
  const cassandra = new FakeCassandra();
  const registry = new DataRightsRegistry();
  const inbox = {
    delete: vi.fn(async () => ({ affected: rows.inbox.length })),
    find: vi.fn(async () => rows.inbox),
  };
  const preferences = {
    delete: vi.fn(async () => ({ affected: rows.preferences.length })),
    find: vi.fn(async () => rows.preferences),
  };

  // P34 added `device_tokens` to this contributor. The fakes answer "no
  // devices", which is what an account that has only ever used the web looks
  // like — the devices-specific assertions live in the notification suite.
  const devices = {
    eraseFor: vi.fn(async () => 0),
    listFor: vi.fn(async () => []),
  };

  const contributor = new NotificationDataRightsContributor(
    inbox as never,
    preferences as never,
    cassandra as never,
    devices as never,
    devices as never,
    registry,
  );
  contributor.onModuleInit();
  return { registry, cassandra, inbox, preferences, devices };
};

describe('NotificationDataRightsContributor', () => {
  it('registers itself under its module name', () => {
    const { registry } = buildNotification({ inbox: [], preferences: [] });
    expect(registry.registered()).toEqual(['notification']);
  });

  it('erases both PostgreSQL tables and reports what it removed', async () => {
    const { registry, inbox, preferences } = buildNotification({
      inbox: [{}, {}],
      preferences: [{}],
    });

    const [result] = await registry.eraseAll(USER);
    // No foreign key to `users` — these tables predate it — so nothing cascades
    // and the deletion has to be explicit.
    expect(inbox.delete).toHaveBeenCalledWith({ userId: USER });
    expect(preferences.delete).toHaveBeenCalledWith({ userId: USER });
    expect(result?.removed).toMatchObject({ inbox_items: 2, notification_preferences: 1 });
  });

  it('deletes each send’s partition before dropping the recipient’s', async () => {
    const { registry, cassandra } = buildNotification({ inbox: [], preferences: [] });
    await registry.eraseAll(USER);

    const cql = cassandra.statements.map((statement) => statement.cql.trim());
    // Read the ids, delete each send once (deduplicated), then the recipient.
    expect(cql[0]).toContain('SELECT notification_id FROM notification_log');
    expect(cql.filter((statement) => statement.includes('notification_log_by_id'))).toHaveLength(2);
    expect(cql.at(-1)).toContain('DELETE FROM notification_log WHERE recipient_key = ?');
    expect(cassandra.statements.at(-1)?.params).toEqual([USER]);
  });

  it('never touches the suppression list', async () => {
    const { registry, cassandra } = buildNotification({ inbox: [], preferences: [] });
    await registry.eraseAll(USER);
    // A bounce or a complaint is a fact about an address, not about an account.
    expect(JSON.stringify(cassandra.statements)).not.toContain('suppression');
  });

  it('exports what the subject would recognise as theirs', async () => {
    const { registry } = buildNotification({
      inbox: [
        {
          templateKey: 'account.registration',
          category: 'account',
          title: 'Welcome',
          body: 'Your account is ready.',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          readAt: null,
        },
      ],
      preferences: [
        {
          category: 'account',
          email: true,
          sms: false,
          push: true,
          inbox: true,
          marketingOptIn: false,
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ],
    });

    const [section] = await registry.exportAll(USER);
    expect(section?.ok).toBe(true);
    // Parsed against the contract the recipient's tooling reads — and by the
    // module that knows what the rows mean, which is the point of the split.
    expect(NotificationExportSectionSchema.safeParse(section?.data).success).toBe(true);
  });
});

/**
 * A registered profile contributor over one row (or none).
 *
 * P18 widened it from one table to three, so the fake is a `DataSource` rather
 * than a repository: the three deletes and the two reads it makes are the
 * behaviour under test — children before the parent, and a `null` export for an
 * account that never wrote a profile.
 */
const buildProfile = (profile: Record<string, unknown> | null) => {
  const registry = new DataRightsRegistry();

  const deletes: Record<string, unknown[]> = {};
  const repository = (name: string) => ({
    delete: vi.fn(async (where: unknown) => {
      (deletes[name] ??= []).push(where);
      // Only `profiles` has a row in this fake: field values and badges cascade
      // from it and are counted separately, which is what the receipt reports.
      return { affected: name === 'Profile' && profile !== null ? 1 : 0 };
    }),
    findOne: vi.fn(async () => (name === 'Profile' ? profile : null)),
    find: vi.fn(async () => []),
    createQueryBuilder: () => ({
      innerJoin: () => builder,
      where: () => builder,
      orderBy: () => builder,
      select: () => builder,
      getRawMany: async () => [],
    }),
  });

  const builder = {
    innerJoin: () => builder,
    where: () => builder,
    orderBy: () => builder,
    select: () => builder,
    getRawMany: async () => [] as unknown[],
  };

  const dataSource = {
    getRepository: (entity: { name: string }) => repository(entity.name),
  };

  new ProfileDataRightsContributor(
    dataSource as never,
    registry,
    // `PROF-6`'s links (P87d): this fake has no `profile_recommendations`, and
    // a store built on it would answer nothing — which is what the two stubs
    // say, so the assertions below stay about the four tables they are about.
    { eraseFor: async () => 0, exportFor: async () => [] } as never,
  ).onModuleInit();
  return { registry, deletes };
};

describe('ProfileDataRightsContributor', () => {
  it('deletes all five of its tables explicitly rather than relying on the cascade', async () => {
    const { registry, deletes } = buildProfile({ datingEnabled: true, datingChangedAt: null });
    const [result] = await registry.eraseAll(USER);

    // `ErasureService` deletes the `users` row *last*, so a cascade would make
    // this module's data the one thing that survives a partial erasure.
    expect(deletes['ProfileFieldValueRow']).toEqual([{ userId: USER }]);
    expect(deletes['UserBadgeRow']).toEqual([{ userId: USER }]);
    // P70 · `GEO-3`: a dater's Travel Mode destination.
    expect(deletes['ProfileTravelRow']).toEqual([{ userId: USER }]);
    expect(deletes['Profile']).toEqual([{ userId: USER }]);
    expect(result?.removed).toEqual({
      profile_field_values: 0,
      user_badges: 0,
      profile_travel: 0,
      // P87d · `PROF-6`: the links this account sent, was named by and accepted.
      // The stub above answers zero; the real deletion is
      // `profile-recommendations.integration.test.ts`, where the point is that
      // a spent link is *deleted* rather than detached.
      profile_recommendations: 0,
      profiles: 1,
    });
  });

  it('exports the profile, and null for an account that has no row', async () => {
    const withRow = buildProfile({
      datingEnabled: true,
      datingChangedAt: new Date('2026-02-01T00:00:00.000Z'),
      displayName: 'Ada',
      bio: null,
      homeLocationId: null,
      language: 'en',
      completionPct: 20,
      privacy: { hideGroups: false, hideInterests: false, dmControl: 'anyone', hideStats: false },
      spotifyConnectedAt: null,
    });
    const [section] = await withRow.registry.exportAll(USER);
    expect(ProfileExportSectionSchema.safeParse(section?.data).success).toBe(true);
    expect(section?.data).toMatchObject({
      datingEnabled: true,
      datingChangedAt: '2026-02-01T00:00:00.000Z',
      displayName: 'Ada',
      completionPct: 20,
      fields: [],
      badges: [],
    });

    const without = buildProfile(null);
    const [empty] = await without.registry.exportAll(USER);
    expect(empty?.data).toBeNull();
  });

  it('is idempotent: a second erasure removes nothing and succeeds', async () => {
    const { registry } = buildProfile(null);
    const [result] = await registry.eraseAll(USER);
    expect(result).toMatchObject({
      ok: true,
      removed: { profiles: 0, profile_field_values: 0, user_badges: 0 },
    });
  });
});
