/* oxlint-disable no-await-in-loop -- table cases run one after another against their own
 * harness, so a failure names the case that caused it. */
/**
 * The business module's plumbing: its data-rights contributors, the digest
 * store and listener, the analytics source, the moderation-board contributor,
 * the team controller and the staging seed.
 *
 * None of these carries a product rule; each carries one or two decisions a
 * refactor could drop silently — a batch of nothing that must not query, a
 * count the driver may omit reported as zero, an erasure that unclaims rather
 * than deletes, a grant error mapped to the status that names it.
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { StagingSeedLedger } from '../../../src/infra/staging-seed/staging-seed.ledger.js';
import { BusinessAnalyticsSource } from '../../../src/modules/business/analytics/business-analytics.source.js';
import { BusinessDataRightsContributor } from '../../../src/modules/business/business-data-rights.contributor.js';
import { BusinessTeamController } from '../../../src/modules/business/business-team.controller.js';
import { BusinessDigestListener } from '../../../src/modules/business/digest/business-digest.listener.js';
import { BusinessDigestStore } from '../../../src/modules/business/digest/business-digest.store.js';
import { BusinessPageDataRightsContributor } from '../../../src/modules/business/page/business-page-data-rights.contributor.js';
import {
  BusinessStagingSeedContributor,
  SEED_BUSINESS_KIND,
  SEED_PRODUCT_KIND,
} from '../../../src/modules/business/staging-seed.contributor.js';
import { BusinessQueueContributor } from '../../../src/modules/business/submissions/business-queue.contributor.js';
import { RoleGrantRejectedError } from '../../../src/modules/config/rbac/rbac.types.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { SEED_ACCOUNT_KIND } from '../../../src/modules/identity/staging-seed.contributor.js';
import {
  SEED_LOCATION_KIND,
  SEED_PRIMARY_CITY,
} from '../../../src/modules/geo/staging-seed.contributor.js';
import {
  SEED_CATEGORY_KIND,
  SEED_EXPERIENCE_CATEGORY,
  SEED_FOOD_CATEGORY,
  SEED_PRIMARY_CATEGORY,
  SEED_VENUE_CATEGORY,
} from '../../../src/modules/taxonomy/staging-seed.contributor.js';
import { BUSINESS, OWNER } from './support/fakes.js';
import { recordingManager, type RecordingOptions } from './support/recording-manager.js';

const T = new Date('2026-01-01T00:00:00Z');

interface Registered {
  name: string;
  erase: (userId: string) => Promise<unknown>;
  exportFor: (userId: string) => Promise<unknown>;
}

function registryOf() {
  const entries: Registered[] = [];
  return { entries, registry: { register: (entry: Registered) => entries.push(entry) } };
}

describe('BusinessDataRightsContributor', () => {
  it('deletes the personal rows, unclaims the listings and reports both', async () => {
    const h = recordingManager({ answers: { delete: { affected: 2 }, update: {} } });
    const { entries, registry } = registryOf();
    new BusinessDataRightsContributor(h.dataSource, registry as never).onModuleInit();

    expect(await entries[0]?.erase(OWNER)).toEqual({
      removed: { business_submissions: 2, business_reports: 2, verifications: 2 },
      retained: { businesses_unclaimed: 0 },
    });
    expect(h.callsOf('update')[0]?.args).toEqual([
      { ownerUserId: OWNER },
      { ownerUserId: null, claimedAt: null },
    ]);
  });

  it('reads zero when the driver reports no counts', async () => {
    const h = recordingManager({ answers: { delete: {} } });
    const { entries, registry } = registryOf();
    new BusinessDataRightsContributor(h.dataSource, registry as never).onModuleInit();
    expect(await entries[0]?.erase(OWNER)).toMatchObject({
      removed: { business_submissions: 0 },
    });
  });

  it('exports each section with ISO dates, a never-claimed listing as null', async () => {
    const h = recordingManager({
      answers: {
        'BusinessRow.find': [
          { id: 'b1', name: 'A', slug: 'a', status: 'published', claimedAt: T },
          { id: 'b2', name: 'B', slug: 'b', status: 'draft', claimedAt: null },
        ],
        'BusinessSubmissionRow.find': [
          { id: 's', kind: 'claim', status: 'pending', contactEmail: 'x@y', createdAt: T },
        ],
        'BusinessReportRow.find': [
          { id: 'r', businessId: BUSINESS, kind: 'duplicate', createdAt: T },
        ],
        'VerificationRow.find': [{ id: 'v', kind: 'license', status: 'approved', createdAt: T }],
      },
    });
    const { entries, registry } = registryOf();
    new BusinessDataRightsContributor(h.dataSource, registry as never).onModuleInit();
    const exported = (await entries[0]?.exportFor(OWNER)) as Record<string, unknown[]>;
    expect(exported.ownedBusinesses).toEqual([
      { id: 'b1', name: 'A', slug: 'a', status: 'published', claimedAt: T.toISOString() },
      { id: 'b2', name: 'B', slug: 'b', status: 'draft', claimedAt: null },
    ]);
    expect(exported.submissions?.[0]).toMatchObject({ contactEmail: 'x@y' });
    expect(exported.reports).toHaveLength(1);
    expect(exported.verifications).toHaveLength(1);
  });
});

describe('BusinessPageDataRightsContributor', () => {
  it('detaches the author from posts and albums and exports what they wrote', async () => {
    const h = recordingManager({
      answers: {
        'BusinessPostRow.update': { affected: 3 },
        'PortfolioAlbumRow.update': {},
        'BusinessPostRow.findBy': [{ id: 'p', businessId: BUSINESS, title: 'Post', createdAt: T }],
        'PortfolioAlbumRow.findBy': [
          { id: 'a', businessId: BUSINESS, title: 'Album', createdAt: T },
        ],
      },
    });
    const { entries, registry } = registryOf();
    new BusinessPageDataRightsContributor(registry as never, h.dataSource).onModuleInit();

    expect(entries[0]?.name).toBe('business_page');
    expect(await entries[0]?.erase(OWNER)).toEqual({
      removed: {},
      retained: { business_posts: 3, portfolio_albums: 0 },
    });
    expect(await entries[0]?.exportFor(OWNER)).toEqual({
      posts: [{ id: 'p', businessId: BUSINESS, title: 'Post', createdAt: T.toISOString() }],
      portfolioAlbums: [
        { id: 'a', businessId: BUSINESS, title: 'Album', createdAt: T.toISOString() },
      ],
    });
  });
});

function digestStore(options: RecordingOptions = {}) {
  const h = recordingManager(options);
  return {
    ...h,
    store: new BusinessDigestStore(
      h.manager.getRepository('BusinessDigestRow') as never,
      h.dataSource,
    ),
  };
}

describe('BusinessDigestStore', () => {
  it('reads one, keys a batch, and never queries for an empty batch or budget', async () => {
    const h = digestStore({
      answers: { findOne: { businessId: BUSINESS }, find: [{ businessId: BUSINESS }] },
    });
    expect(await h.store.findOne(BUSINESS)).toEqual({ businessId: BUSINESS });
    expect((await h.store.findMany([])).size).toBe(0);
    expect(await h.store.oldestDigests(0)).toEqual([]);
    expect(h.calls).toHaveLength(1);
    expect((await h.store.findMany([BUSINESS])).has(BUSINESS)).toBe(true);
    expect(await h.store.oldestDigests(3)).toHaveLength(1);
  });

  it('upserts on the listing and deletes by it', async () => {
    const h = digestStore();
    await h.store.replace({ businessId: BUSINESS } as never);
    await h.store.remove(BUSINESS, h.manager);
    expect(h.callsOf('upsert')[0]?.args[1]).toEqual({ conflictPaths: ['businessId'] });
    expect(h.callsOf('delete')[0]?.args[0]).toEqual({ businessId: BUSINESS });
  });
});

describe('BusinessDigestListener', () => {
  it('enqueues a rebuild for a business review only, and survives a queue outage', async () => {
    const added: unknown[] = [];
    let fail: unknown = null;
    const listener = new BusinessDigestListener({
      add: async (...args: unknown[]) => {
        if (fail !== null) throw fail;
        added.push(args);
      },
    } as never);

    await listener.handle({ payload: undefined } as never);
    await listener.handle({ payload: { entityType: 'product', entityId: 'p' } } as never);
    await listener.handle({ payload: { entityType: 'business', entityId: 7 } } as never);
    expect(added).toEqual([]);

    await listener.handle({ payload: { entityType: 'business', entityId: BUSINESS } } as never);
    expect((added[0] as unknown[])[2]).toEqual({ businessId: BUSINESS });

    for (const failure of [new Error('down'), 'odd']) {
      fail = failure;
      await expect(
        listener.handle({ payload: { entityType: 'business', entityId: BUSINESS } } as never),
      ).resolves.toBeUndefined();
    }
  });
});

describe('BusinessAnalyticsSource', () => {
  it('registers itself and turns each product-day into one fact per counter', async () => {
    const h = recordingManager({
      query: [
        [
          {
            product_id: 'p',
            business_id: BUSINESS,
            category_id: 'c',
            likes: 1,
            wishlists: 2,
            rates: 3,
            gifts: 4,
            create_events: 5,
            shares: 6,
            visits: 7,
          },
        ],
      ],
    });
    const registered: { name: string; factsFor: (from: Date) => Promise<unknown[]> }[] = [];
    const source = new BusinessAnalyticsSource(
      { register: (entry: (typeof registered)[number]) => registered.push(entry) } as never,
      h.dataSource,
    );
    source.onModuleInit();
    expect(registered[0]?.name).toBe('business');

    const facts = await registered[0]!.factsFor(T);
    expect(h.callsOf('query')[0]?.args[1]).toEqual(['2026-01-01']);
    expect(facts.length).toBeGreaterThanOrEqual(7);
  });
});

describe('BusinessQueueContributor', () => {
  it('lists nothing without a board, and counts pending submissions with one', async () => {
    const submissions = {
      list: async (filter: unknown) => {
        expect(filter).toEqual({ status: 'pending', limit: 1, offset: 0 });
        return { items: [], total: 4 };
      },
    };
    expect(() =>
      new BusinessQueueContributor(undefined, submissions as never).onModuleInit(),
    ).not.toThrow();

    const registered: { queue: string; pending: () => Promise<number> }[] = [];
    new BusinessQueueContributor(
      { register: (entry: (typeof registered)[number]) => registered.push(entry) } as never,
      submissions as never,
    ).onModuleInit();
    expect(registered[0]?.queue).toBe('business_submissions');
    expect(await registered[0]?.pending()).toBe(4);
  });
});

function team(error?: unknown) {
  const calls: unknown[][] = [];
  const rbac = {
    assignmentsAt: async (scope: string) => [{ id: 'a', scope }],
    grant: async (...args: unknown[]) => {
      calls.push(args);
      if (error !== undefined) throw error;
      return { id: 'grant' };
    },
    revoke: async (...args: unknown[]) => {
      calls.push(args);
      if (error !== undefined) throw error;
    },
  };
  const businesses = {
    findById: async (id: string) => (id === BUSINESS ? { id } : undefined),
  };
  return { calls, controller: new BusinessTeamController(rbac as never, businesses as never) };
}

describe('BusinessTeamController', () => {
  const principal = { id: OWNER } as Principal;

  it('lists, grants at the business and revokes guarded by it', async () => {
    const { controller, calls } = team();
    expect(await controller.list({ businessId: BUSINESS })).toEqual([{ id: 'a', scope: BUSINESS }]);
    expect(
      await controller.invite(principal, { businessId: BUSINESS }, {
        userId: OWNER,
        role: 'business.manager',
      } as never),
    ).toEqual({ id: 'grant' });
    expect(calls[0]?.[0]).toMatchObject({ role: 'business.manager', scopeId: BUSINESS });
    await controller.remove(principal, { businessId: BUSINESS, assignmentId: 'a' } as never);
    expect(calls[1]).toEqual(['a', OWNER, BUSINESS]);
  });

  it('is a 404 at an id that is not a listing — an organization’s team is its own route (P101a)', async () => {
    const { controller, calls } = team();
    const organization = '0a0a0a0a-5555-4000-8000-000000000001';
    await expect(controller.list({ businessId: organization })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      controller.invite(principal, { businessId: organization }, {
        userId: OWNER,
        role: 'business.owner',
      } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller.remove(principal, { businessId: organization, assignmentId: 'a' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(calls).toEqual([]);
  });

  it('refuses a role that is not a business role before asking', async () => {
    const { controller, calls } = team();
    await expect(
      controller.invite(principal, { businessId: BUSINESS }, {
        userId: OWNER,
        role: 'super_admin',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(calls).toEqual([]);
  });

  it('maps each grant refusal to the status that names it', async () => {
    const cases: [unknown, unknown][] = [
      [new RoleGrantRejectedError('not_found', 'x'), NotFoundException],
      [new RoleGrantRejectedError('already_granted', 'x'), ConflictException],
      [new RoleGrantRejectedError('unknown_module', 'x'), BadRequestException],
    ];
    for (const [error, expected] of cases) {
      await expect(
        team(error).controller.invite(principal, { businessId: BUSINESS }, {
          userId: OWNER,
          role: 'business.manager',
        } as never),
      ).rejects.toBeInstanceOf(expected as never);
      await expect(
        team(error).controller.remove(principal, {
          businessId: BUSINESS,
          assignmentId: 'a',
        } as never),
      ).rejects.toBeInstanceOf(expected as never);
    }
    const plain = new Error('db down');
    await expect(
      team(plain).controller.remove(principal, {
        businessId: BUSINESS,
        assignmentId: 'a',
      } as never),
    ).rejects.toBe(plain);
  });
});

function ledger(withPrimaryCity: boolean) {
  const l = new StagingSeedLedger();
  l.put(SEED_ACCOUNT_KIND, 'role-business.owner', 'owner-id');
  l.put(SEED_ACCOUNT_KIND, 'role-business.administrator', 'admin-id');
  for (const key of [
    SEED_PRIMARY_CATEGORY,
    SEED_VENUE_CATEGORY,
    SEED_FOOD_CATEGORY,
    SEED_EXPERIENCE_CATEGORY,
  ]) {
    l.put(SEED_CATEGORY_KIND, key, `cat-${key}`);
  }
  l.put(SEED_LOCATION_KIND, withPrimaryCity ? SEED_PRIMARY_CITY : 'elsewhere', 'loc-id');
  return l;
}

describe('BusinessStagingSeedContributor', () => {
  it('registers itself and seeds two listings with six products each, counting new rows', async () => {
    const h = recordingManager({
      query: (sql: string) =>
        sql.includes('INSERT INTO business_categories')
          ? [{ business_id: 'b' }]
          : [{ written: true }],
    });
    const registered: unknown[] = [];
    const contributor = new BusinessStagingSeedContributor(
      { register: (entry: unknown) => registered.push(entry) } as never,
      h.dataSource,
    );
    contributor.onModuleInit();
    expect(registered).toEqual([contributor]);

    const l = ledger(true);
    const outcome = await contributor.seed(l);
    expect(outcome).toEqual({ written: { businesses: 2, business_categories: 2, products: 12 } });
    expect(l.keysOf(SEED_BUSINESS_KIND)).toHaveLength(2);
    expect(l.keysOf(SEED_PRODUCT_KIND)).toHaveLength(12);
  });

  it('counts nothing on a rerun where every row already existed, in any seeded city', async () => {
    const h = recordingManager({
      query: (sql: string) => (sql.includes('categories') ? [] : [{ written: false }]),
    });
    const contributor = new BusinessStagingSeedContributor(
      { register: () => undefined } as never,
      h.dataSource,
    );
    expect(await contributor.seed(ledger(false))).toEqual({
      written: { businesses: 0, business_categories: 0, products: 0 },
    });
  });
});
