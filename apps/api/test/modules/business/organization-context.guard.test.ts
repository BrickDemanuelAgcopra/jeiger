/**
 * `OrganizationContextGuard` writes the organization's owner as the plan holder
 * (ADR-176, TASK-198b), the way `BusinessCategoryContextGuard` does for a
 * listing: one read, never a refusal, `null` for an unknown organization and
 * absent when the store cannot answer.
 */

import { describe, expect, it } from 'vitest';

import { OrganizationContextGuard } from '../../../src/modules/business/organizations/organization-context.guard.js';

const ORGANIZATION = '33333333-2222-4333-8444-555555555555';
const FOUNDER = '11111111-2222-4333-8444-555555555555';

class FakeOrganizations {
  reads = 0;
  fails = false;
  owner: string | null = FOUNDER;
  known = true;

  async organizationOf(organizationId: string) {
    this.reads += 1;
    if (this.fails) throw new Error('connection refused');
    if (!this.known) return null;
    return { id: organizationId, name: 'Luigi’s Group', status: 'active', ownerUserId: this.owner };
  }
}

function contextOf(request: Record<string, unknown>) {
  return { switchToHttp: () => ({ getRequest: () => request }) } as never;
}

function guardOver(organizations: FakeOrganizations) {
  return new OrganizationContextGuard(organizations as never);
}

describe('OrganizationContextGuard', () => {
  it('writes the founder as the plan holder, in one read', async () => {
    const organizations = new FakeOrganizations();
    const request: Record<string, unknown> = { params: { organizationId: ORGANIZATION } };

    expect(await guardOver(organizations).canActivate(contextOf(request))).toBe(true);
    expect(request['planHolder']).toEqual({ userId: FOUNDER, audience: 'business' });
    expect(organizations.reads).toBe(1);
  });

  it('writes a null holder for an unknown organization, and still allows through', async () => {
    const organizations = new FakeOrganizations();
    organizations.known = false;
    const request: Record<string, unknown> = { params: { organizationId: ORGANIZATION } };

    expect(await guardOver(organizations).canActivate(contextOf(request))).toBe(true);
    expect(request['planHolder']).toEqual({ userId: null, audience: 'business' });
  });

  it('writes a null holder once the founder is erased', async () => {
    const organizations = new FakeOrganizations();
    organizations.owner = null;
    const request: Record<string, unknown> = { params: { organizationId: ORGANIZATION } };

    await guardOver(organizations).canActivate(contextOf(request));
    expect(request['planHolder']).toEqual({ userId: null, audience: 'business' });
  });

  it('leaves the holder absent when the store cannot answer', async () => {
    const organizations = new FakeOrganizations();
    organizations.fails = true;
    const request: Record<string, unknown> = { params: { organizationId: ORGANIZATION } };

    expect(await guardOver(organizations).canActivate(contextOf(request))).toBe(true);
    expect(request['planHolder']).toBeUndefined();
  });

  it('does nothing on POST /organizations, which has no subject yet', async () => {
    const organizations = new FakeOrganizations();
    const request: Record<string, unknown> = { params: {} };

    await guardOver(organizations).canActivate(contextOf(request));
    expect(request['planHolder']).toBeUndefined();
    expect(organizations.reads).toBe(0);
  });

  it('a second attachment reads nothing', async () => {
    const organizations = new FakeOrganizations();
    const request: Record<string, unknown> = { params: { organizationId: ORGANIZATION } };

    await guardOver(organizations).canActivate(contextOf(request));
    await guardOver(organizations).canActivate(contextOf(request));
    expect(organizations.reads).toBe(1);
  });

  it('ignores a holder named in the body or query', async () => {
    const organizations = new FakeOrganizations();
    const request: Record<string, unknown> = {
      params: { organizationId: ORGANIZATION },
      query: { planHolder: 'someone-else' },
      body: { planHolder: { userId: 'someone-else' } },
    };

    await guardOver(organizations).canActivate(contextOf(request));
    expect(request['planHolder']).toEqual({ userId: FOUNDER, audience: 'business' });
  });
});
