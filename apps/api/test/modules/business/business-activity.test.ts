/**
 * The business activity log — `TASK-033`.
 *
 * The service is thin on purpose, so what is worth testing is the one thing it
 * decides: **which rows this listing may see**. Everything else is
 * `AuditService.page`, which P31 already covers.
 *
 *  - the listing's own row is always asked for;
 *  - its products, submissions, verifications, closures and reports come from
 *    one query and are passed through as `(type, id)` pairs;
 *  - current role grants are included, so "who added Sam to the team" is
 *    answerable from the dashboard;
 *  - **no free query ever reaches `AuditService`** — an empty ref list must
 *    answer nothing rather than drop the filter, because dropping it would hand
 *    one shop the whole platform's audit log.
 */

import { describe, expect, it } from 'vitest';

import { BusinessActivityService } from '../../../src/modules/business/activity/business-activity.service.js';
import { AuditService, type AuditQuery } from '../../../src/modules/config/audit.service.js';
import type { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import type { BusinessStore } from '../../../src/modules/business/business.store.js';
import { BUSINESS, OTHER_BUSINESS } from './support/fakes.js';

const PRODUCT = 'aaaaaaaa-1111-4111-8111-111111111111';
const SUBMISSION = 'bbbbbbbb-1111-4111-8111-111111111111';
const ASSIGNMENT = 'cccccccc-1111-4111-8111-111111111111';

function serviceWith(options: {
  readonly children?: readonly { entityType: string; entityId: string }[];
  readonly assignments?: readonly { id: string }[];
}): { service: BusinessActivityService; asked: AuditQuery[] } {
  const asked: AuditQuery[] = [];

  const store = {
    activityEntityIds: async () => [...(options.children ?? [])],
  } as unknown as BusinessStore;
  const rbac = {
    assignmentsAt: async () => [...(options.assignments ?? [])],
  } as unknown as RbacService;
  const audit = {
    page: async (query: AuditQuery) => {
      asked.push(query);
      return { items: [], nextCursor: null };
    },
  } as unknown as AuditService;

  return { service: new BusinessActivityService(store, rbac, audit), asked };
}

describe('BusinessActivityService', () => {
  it('always asks for the listing’s own row', async () => {
    const { service, asked } = serviceWith({});
    await service.page(BUSINESS);

    expect(asked[0]?.entityRefs).toEqual([{ entityType: 'business', entityId: BUSINESS }]);
  });

  it('includes the children the store found and the grants rbac holds', async () => {
    const { service, asked } = serviceWith({
      children: [
        { entityType: 'product', entityId: PRODUCT },
        { entityType: 'business_submission', entityId: SUBMISSION },
      ],
      assignments: [{ id: ASSIGNMENT }],
    });
    await service.page(BUSINESS);

    expect(asked[0]?.entityRefs).toEqual([
      { entityType: 'business', entityId: BUSINESS },
      { entityType: 'product', entityId: PRODUCT },
      { entityType: 'business_submission', entityId: SUBMISSION },
      { entityType: 'role_assignment', entityId: ASSIGNMENT },
    ]);
  });

  it('never asks a question that is not scoped to this listing', async () => {
    const { service, asked } = serviceWith({ children: [] });
    await service.page(OTHER_BUSINESS, { limit: 10, cursor: 'abc' });

    const query = asked[0];
    expect(query?.entityRefs).toBeDefined();
    // The two single-entity filters stay unset: they are the console's, and
    // setting either here would narrow rather than scope.
    expect(query?.entityType).toBeUndefined();
    expect(query?.entityId).toBeUndefined();
    expect(query?.actorId).toBeUndefined();
    expect(query).toMatchObject({ limit: 10, cursor: 'abc' });
  });

  it('omits paging options the caller did not give, rather than sending undefined', async () => {
    const { service, asked } = serviceWith({});
    await service.page(BUSINESS);

    expect(Object.keys(asked[0] ?? {})).toEqual(['entityRefs']);
  });
});
