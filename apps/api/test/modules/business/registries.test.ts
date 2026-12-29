/**
 * The three cross-module seams this module opens (`MED-1`, `AUTH-6`, `TAX-4`).
 *
 * Each is a *registration* rather than an import, which is the pattern
 * `ProfileModule` established — and each has a failure mode that is silent
 * without a test:
 *
 * 1. **The media owner type.** `MEDIA_OWNER_TYPES` has carried an unclaimed
 *    `business` entry since P17, which the registry answers as a 403 on every
 *    upload. Claiming it means a business gallery works; getting `isVisible`
 *    wrong means an unpublished listing's photos are readable by anybody.
 * 2. **Data rights.** Erasure **unclaims** a listing rather than deleting it
 *    (ADR-026) and deletes the personal half. A contributor that deleted the
 *    listing would remove a public record on one person's request; one that
 *    left the submissions would leave their contact address behind.
 * 3. **`request.categoryIds`.** PDD §6 step 3's input, which
 *    `entitlement-context.ts` has said since P14 that P19 would attach. It must
 *    never refuse and never accept a caller-supplied value.
 */

import { describe, expect, it } from 'vitest';

import { BusinessCategoryContextGuard } from '../../../src/modules/business/category-context.guard.js';
import { BusinessDataRightsContributor } from '../../../src/modules/business/business-data-rights.contributor.js';
import { BusinessEvents } from '../../../src/modules/business/business.events.js';
import { BusinessMediaOwnerContributor } from '../../../src/modules/business/media/business-media-owner.contributor.js';
import { BusinessService } from '../../../src/modules/business/listing/business.service.js';
import {
  BUSINESS,
  CLAIMANT,
  FakeAttributeService,
  FakeAudit,
  FakeBusinessStore,
  FakeCategoryService,
  FakeEventBus,
  FakeLocationService,
  OWNER,
  RESTAURANT,
  businessRow,
  fakeConfig,
  fakeDataSource,
} from './support/fakes.js';

const PRINCIPAL = { id: OWNER } as never;

/** A `MediaOwnerRegistry` that remembers who registered. */
class FakeMediaRegistry {
  readonly registered: string[] = [];
  register(contributor: { ownerType: string }): void {
    this.registered.push(contributor.ownerType);
  }
}

/** An `RbacService` whose `can` answers whatever the test says. */
class FakeScopedRbac {
  readonly asked: { userId: string; permission: string; scopeId?: string }[] = [];
  constructor(private readonly allow: boolean) {}
  async can(userId: string, permission: string, scopeId?: string): Promise<boolean> {
    this.asked.push({ userId, permission, scopeId });
    return this.allow;
  }
}

describe('the media owner type', () => {
  it('claims `business`, which was a 403 on every upload until now', () => {
    const registry = new FakeMediaRegistry();
    const contributor = new BusinessMediaOwnerContributor(
      registry as never,
      new FakeScopedRbac(true) as never,
      new FakeBusinessStore() as never,
    );
    contributor.onModuleInit();
    expect(registry.registered).toEqual(['business']);
  });

  it('asks permission.business.edit at this listing’s scope, not platform-wide', async () => {
    // The scoped form is what stops an Owner of one business managing another's
    // gallery — the whole reason `RbacService.can` takes a scope.
    const store = new FakeBusinessStore();
    store.put(businessRow({ id: BUSINESS }));
    const rbac = new FakeScopedRbac(true);
    const contributor = new BusinessMediaOwnerContributor(
      new FakeMediaRegistry() as never,
      rbac as never,
      store as never,
    );

    expect(await contributor.canManage(PRINCIPAL, BUSINESS)).toBe(true);
    expect(rbac.asked).toEqual([
      { userId: OWNER, permission: 'permission.business.edit', scopeId: BUSINESS },
    ]);
  });

  it('refuses management of a listing that does not exist', async () => {
    const rbac = new FakeScopedRbac(true);
    const contributor = new BusinessMediaOwnerContributor(
      new FakeMediaRegistry() as never,
      rbac as never,
      new FakeBusinessStore() as never,
    );

    expect(await contributor.canManage(PRINCIPAL, BUSINESS)).toBe(false);
    expect(rbac.asked).toHaveLength(0);
  });

  it('shows a published listing’s gallery to anybody, signed in or not', async () => {
    const store = new FakeBusinessStore();
    store.put(businessRow({ id: BUSINESS, status: 'published' }));
    const contributor = new BusinessMediaOwnerContributor(
      new FakeMediaRegistry() as never,
      new FakeScopedRbac(false) as never,
      store as never,
    );

    expect(await contributor.isVisible(null, BUSINESS)).toBe(true);
  });

  it('hides an unpublished listing’s gallery from everybody but its editors', async () => {
    const store = new FakeBusinessStore();
    store.put(businessRow({ id: BUSINESS, status: 'draft' }));

    const stranger = new BusinessMediaOwnerContributor(
      new FakeMediaRegistry() as never,
      new FakeScopedRbac(false) as never,
      store as never,
    );
    expect(await stranger.isVisible(null, BUSINESS)).toBe(false);
    expect(await stranger.isVisible(PRINCIPAL, BUSINESS)).toBe(false);

    const editor = new BusinessMediaOwnerContributor(
      new FakeMediaRegistry() as never,
      new FakeScopedRbac(true) as never,
      store as never,
    );
    expect(await editor.isVisible(PRINCIPAL, BUSINESS)).toBe(true);
  });
});

/**
 * A repository over one of the fake store's maps, keyed by its owner column.
 *
 * `T extends { id: string }` and nothing more: the entity rows are classes with
 * declared fields rather than index signatures, so the lookup goes through a
 * cast at the one place it needs one.
 */
function repositoryOver<T extends { id: string }>(map: Map<string, T>, field: string) {
  const ownerOf = (row: T): unknown => (row as unknown as Record<string, unknown>)[field];

  return {
    async find({ where }: { where: Record<string, unknown> }) {
      return [...map.values()].filter((row) => ownerOf(row) === where[field]);
    },
    async delete(where: Record<string, unknown>) {
      let affected = 0;
      for (const [id, row] of map) {
        if (ownerOf(row) !== where[field]) continue;
        map.delete(id);
        affected += 1;
      }
      return { affected };
    },
  };
}

/** A `DataSource` over the fake store's maps, for the four repositories used. */
function dataSourceOver(store: FakeBusinessStore) {
  return {
    getRepository: (entity: { name: string }) => {
      switch (entity.name) {
        case 'BusinessRow':
          return {
            async find({ where }: { where: { ownerUserId: string } }) {
              return [...store.businesses.values()].filter(
                (row) => row.ownerUserId === where.ownerUserId,
              );
            },
            async update(where: { ownerUserId: string }, patch: Record<string, unknown>) {
              let affected = 0;
              for (const [id, row] of store.businesses) {
                if (row.ownerUserId !== where.ownerUserId) continue;
                store.businesses.set(id, { ...row, ...patch });
                affected += 1;
              }
              return { affected };
            },
          };
        case 'BusinessSubmissionRow':
          return repositoryOver(store.submissions, 'submittedBy');
        case 'BusinessReportRow':
          return repositoryOver(store.reports, 'reporterUserId');
        default:
          return repositoryOver(store.verifications, 'submittedBy');
      }
    },
  } as never;
}

/** A store holding one owned listing and one row of each personal kind. */
async function seedForErasure() {
  const store = new FakeBusinessStore();
  store.put(businessRow({ id: BUSINESS, ownerUserId: OWNER, claimedAt: new Date() }));
  await store.insertSubmission({
    kind: 'claim',
    payload: {},
    submittedBy: OWNER,
    contactEmail: 'owner@example.com',
  });
  await store.insertReport({
    businessId: BUSINESS,
    kind: 'fraud',
    payload: {},
    reporterUserId: OWNER,
  });
  await store.insertVerification({
    subjectType: 'business',
    subjectId: BUSINESS,
    kind: 'license',
    submittedBy: OWNER,
  });

  const contributor = new BusinessDataRightsContributor(dataSourceOver(store), {
    register: () => undefined,
  } as never);
  return { store, contributor };
}

describe('data rights (AUTH-6)', () => {
  it('unclaims the listing rather than deleting it', async () => {
    // ADR-026. A directory entry belongs to the business, not to whoever
    // happened to claim it.
    const { store, contributor } = await seedForErasure();
    const outcome = await (
      contributor as never as {
        erase(
          userId: string,
        ): Promise<{ removed: Record<string, number>; retained?: Record<string, number> }>;
      }
    ).erase(OWNER);

    const listing = store.businesses.get(BUSINESS);
    expect(listing).toBeDefined();
    expect(listing?.ownerUserId).toBeNull();
    expect(listing?.claimedAt).toBeNull();
    expect(outcome.retained).toEqual({ businesses_unclaimed: 1 });
  });

  it('deletes the personal half — submissions, reports and evidence', async () => {
    const { store, contributor } = await seedForErasure();
    const outcome = await (
      contributor as never as {
        erase(userId: string): Promise<{ removed: Record<string, number> }>;
      }
    ).erase(OWNER);

    expect(store.submissions.size).toBe(0);
    expect(store.reports.size).toBe(0);
    expect(store.verifications.size).toBe(0);
    expect(outcome.removed).toEqual({
      business_submissions: 1,
      business_reports: 1,
      verifications: 1,
    });
  });

  it('is idempotent — a retried job finds nothing left to do', async () => {
    const { contributor } = await seedForErasure();
    const erase = (
      contributor as never as {
        erase(userId: string): Promise<{ removed: Record<string, number> }>;
      }
    ).erase.bind(contributor);

    await erase(OWNER);
    const second = await erase(OWNER);
    expect(Object.values(second.removed).every((count) => count === 0)).toBe(true);
  });

  it('exports what the platform holds, including the listings it released', async () => {
    const { contributor } = await seedForErasure();
    const section = await (
      contributor as never as {
        exportFor(userId: string): Promise<{
          ownedBusinesses: unknown[];
          submissions: { contactEmail: string | null }[];
          reports: unknown[];
          verifications: unknown[];
        }>;
      }
    ).exportFor(OWNER);

    expect(section.ownedBusinesses).toHaveLength(1);
    expect(section.submissions[0]?.contactEmail).toBe('owner@example.com');
    expect(section.reports).toHaveLength(1);
    expect(section.verifications).toHaveLength(1);
  });
});

/** A `BusinessCategoryContextGuard` over one fake store. */
function guardOver(store: FakeBusinessStore) {
  const businesses = new BusinessService(
    fakeDataSource(),
    store as never,
    fakeConfig(),
    new FakeCategoryService() as never,
    new FakeAttributeService() as never,
    new FakeLocationService() as never,
    new FakeAudit() as never,
    new BusinessEvents(new FakeEventBus() as never),
  );
  return new BusinessCategoryContextGuard(businesses);
}

/** An `ExecutionContext` that hands the guard one request object. */
function contextOf(request: Record<string, unknown>) {
  return { switchToHttp: () => ({ getRequest: () => request }) } as never;
}

describe('request.categoryIds — PDD §6 step 3’s input', () => {
  it('writes the listing’s categories onto the request', async () => {
    const store = new FakeBusinessStore();
    store.put(businessRow({ id: BUSINESS }));
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);

    const request: Record<string, unknown> = { params: { businessId: BUSINESS } };
    expect(await guardOver(store).canActivate(contextOf(request))).toBe(true);
    expect(request['categoryIds']).toEqual([RESTAURANT]);
  });

  it('resolves an unknown listing to the empty list, and still allows through', async () => {
    // Empty is the *strict* outcome: `evaluateCategoryEligibility` refuses an
    // empty path whenever the key has any rule, so this denies exactly as an
    // absent field would. Refusing here as well would turn a missing listing
    // into a 403 on a route about to answer 404.
    const request: Record<string, unknown> = { params: { businessId: BUSINESS } };
    expect(await guardOver(new FakeBusinessStore()).canActivate(contextOf(request))).toBe(true);
    expect(request['categoryIds']).toEqual([]);
    expect(request['planHolder']).toEqual({ userId: null, audience: 'business' });
  });

  it('does nothing on a route with no businessId', async () => {
    const request: Record<string, unknown> = { params: {} };
    expect(await guardOver(new FakeBusinessStore()).canActivate(contextOf(request))).toBe(true);
    expect(request['categoryIds']).toBeUndefined();
    expect(request['planHolder']).toBeUndefined();
  });

  it('writes the owner as the plan holder, from the same single read (ADR-176)', async () => {
    const store = new FakeBusinessStore();
    store.put(businessRow({ id: BUSINESS, ownerUserId: OWNER }));
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);

    const request: Record<string, unknown> = { params: { businessId: BUSINESS } };
    await guardOver(store).canActivate(contextOf(request));
    // TASK-324 · and the listing itself, whose own add-ons apply beside the owner's plans.
    expect(request['planHolder']).toEqual({
      userId: OWNER,
      audience: 'business',
      businessId: BUSINESS,
    });
    expect(request['categoryIds']).toEqual([RESTAURANT]);
    expect(store.subjectReads).toBe(1);
  });

  it('writes a null holder for an unclaimed listing', async () => {
    const store = new FakeBusinessStore();
    store.put(businessRow({ id: BUSINESS, ownerUserId: null }));

    const request: Record<string, unknown> = { params: { businessId: BUSINESS } };
    await guardOver(store).canActivate(contextOf(request));
    expect(request['planHolder']).toEqual({ userId: null, audience: 'business' });
  });

  it('leaves both absent when the store cannot answer, and still allows through', async () => {
    const store = new FakeBusinessStore();
    store.subjectOf = async () => {
      throw new Error('connection refused');
    };

    const request: Record<string, unknown> = { params: { businessId: BUSINESS } };
    expect(await guardOver(store).canActivate(contextOf(request))).toBe(true);
    expect(request['categoryIds']).toBeUndefined();
    expect(request['planHolder']).toBeUndefined();
  });

  it('a second attachment reads nothing', async () => {
    const store = new FakeBusinessStore();
    store.put(businessRow({ id: BUSINESS, ownerUserId: OWNER }));
    const request: Record<string, unknown> = { params: { businessId: BUSINESS } };

    await guardOver(store).canActivate(contextOf(request));
    await guardOver(store).canActivate(contextOf(request));
    expect(store.subjectReads).toBe(1);
  });

  it('does not overwrite a value already on the request', async () => {
    // Nest concatenates a class-level and a method-level attachment rather than
    // deduplicating them, so the guard runs twice for one request.
    const store = new FakeBusinessStore();
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);
    const request: Record<string, unknown> = {
      params: { businessId: BUSINESS },
      categoryIds: ['already-resolved'],
    };

    await guardOver(store).canActivate(contextOf(request));
    expect(request['categoryIds']).toEqual(['already-resolved']);
  });

  it('ignores a caller-supplied category in the body or query', async () => {
    // The first rule of `entitlement-context.ts`: pipeline input comes from the
    // server. A caller who could name their own category could unlock a
    // category-gated capability by claiming to be a restaurant.
    const store = new FakeBusinessStore();
    store.put(businessRow({ id: BUSINESS }));
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);

    const request: Record<string, unknown> = {
      params: { businessId: BUSINESS },
      query: { categoryIds: [CLAIMANT] },
      body: { categoryIds: [CLAIMANT] },
    };
    await guardOver(store).canActivate(contextOf(request));
    expect(request['categoryIds']).toEqual([RESTAURANT]);
  });
});
