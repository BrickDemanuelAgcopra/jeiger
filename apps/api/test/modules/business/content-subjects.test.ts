/**
 * The two `ContentSubjectRegistry` contributions `modules/business` makes
 * (`REV-1`, `COL-1`, P22).
 *
 * `modules/content` may not read `businesses` or `products`, so these are what
 * answer "is it visible" and "may this person act as its owner" for both. The
 * two questions are asserted separately because they are *different* questions
 * with different answers, and the interesting cases are the asymmetries:
 *
 * - a **draft** listing is invisible to everyone except somebody who can manage
 *   it, so an owner previewing their own listing can see its reviews;
 * - a **live product on an unpublished listing** is invisible, because a
 *   product is only reachable through a listing that is;
 * - a product's owner is `permission.product.manage` at the **business's**
 *   scope, not the product's, because a role grant is per business.
 *
 * `canActAsOwner` is read twice in opposite directions — it decides who may
 * reply to a review and, when `review.self_review_allowed` is false, who may
 * not write one — which is why a permission that is too *wide* here is as much
 * a bug as one that is too narrow.
 */

import { describe, expect, it } from 'vitest';

import {
  BusinessSubjectContributor,
  ProductSubjectContributor,
} from '../../../src/modules/business/content/business-subject.contributor.js';
import { ContentSubjectRegistry } from '../../../src/modules/content/subjects/content-subject.registry.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { businessRow, FakeBusinessStore } from './support/fakes.js';
import { FakeProductStore, productRow } from './support/product-fakes.js';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const PRODUCT = 'aaaaaaaa-2222-4333-8444-555555555555';
const TEAM_MEMBER = 'bbbbbbbb-2222-4333-8444-555555555555';
const OUTSIDER = 'cccccccc-2222-4333-8444-555555555555';

const principal = (id: string) => ({ id, roles: [] }) as unknown as Principal;

/** An `RbacService` that answers for named (user, permission, scope) triples. */
class ScopedRbac {
  private readonly grants = new Set<string>();

  allow(userId: string, permission: string, scopeId?: string): void {
    this.grants.add(`${userId}|${permission}|${scopeId ?? ''}`);
  }

  async assignmentsAt(scopeId: string): Promise<{ userId: string }[]> {
    return [...this.grants]
      .map((grant) => grant.split('|'))
      .filter(([, , scope]) => scope === scopeId)
      .map(([userId]) => ({ userId: userId ?? '' }));
  }

  async can(userId: string, permission: string, scopeId?: string): Promise<boolean> {
    return this.grants.has(`${userId}|${permission}|${scopeId ?? ''}`);
  }
}

function build() {
  const registry = new ContentSubjectRegistry();
  const businesses = new FakeBusinessStore();
  const products = new FakeProductStore();
  const rbac = new ScopedRbac();

  const business = new BusinessSubjectContributor(registry, rbac as never, businesses as never);
  const product = new ProductSubjectContributor(
    registry,
    rbac as never,
    products as never,
    businesses as never,
  );
  business.onModuleInit();
  product.onModuleInit();

  return { registry, businesses, products, rbac };
}

describe('ownerTeam — who a new review is told to (TASK-309)', () => {
  it('names the listing’s editors, and the catalogue’s managers for a product', async () => {
    const { registry, products, rbac } = build();
    products.products.set(PRODUCT, productRow({ id: PRODUCT, businessId: BUSINESS }));
    rbac.allow(TEAM_MEMBER, 'permission.business.edit', BUSINESS);
    rbac.allow(OUTSIDER, 'permission.product.manage', BUSINESS);

    expect(await registry.ownerTeam('business', BUSINESS)).toEqual({
      businessId: BUSINESS,
      userIds: [TEAM_MEMBER],
    });
    expect(await registry.ownerTeam('product', PRODUCT)).toEqual({
      businessId: BUSINESS,
      userIds: [OUTSIDER],
    });
  });

  it('names nobody for a type that cannot, or a product that is not there', async () => {
    const { registry } = build();
    expect(await registry.ownerTeam('event', BUSINESS)).toBeNull();
    expect(await registry.ownerTeam('product', PRODUCT)).toBeNull();
  });
});

describe('BusinessSubjectContributor', () => {
  it('claims the business subject type', () => {
    const { registry } = build();
    expect(registry.claimed()).toContain('business');
  });

  it('shows a published listing to everybody, including a logged-out reader', async () => {
    const { registry, businesses } = build();
    businesses.put(businessRow({ id: BUSINESS, status: 'published' }));

    expect(await registry.isVisible('business', BUSINESS, null)).toBe(true);
    expect(await registry.isVisible('business', BUSINESS, principal(OUTSIDER))).toBe(true);
  });

  it('hides a draft listing from everybody except somebody who can manage it', async () => {
    const { registry, businesses, rbac } = build();
    businesses.put(businessRow({ id: BUSINESS, status: 'draft' }));
    rbac.allow(TEAM_MEMBER, 'permission.business.edit', BUSINESS);

    expect(await registry.isVisible('business', BUSINESS, null)).toBe(false);
    expect(await registry.isVisible('business', BUSINESS, principal(OUTSIDER))).toBe(false);
    expect(await registry.isVisible('business', BUSINESS, principal(TEAM_MEMBER))).toBe(true);
  });

  it('answers false for a listing that does not exist', async () => {
    const { registry, rbac } = build();
    // Even for somebody the grant would otherwise let through: without the
    // existence check the answer would come from whichever lookup came back
    // empty, which is right for the wrong reason.
    rbac.allow(TEAM_MEMBER, 'permission.business.edit', BUSINESS);
    expect(await registry.isVisible('business', BUSINESS, principal(TEAM_MEMBER))).toBe(false);
    expect(await registry.canActAsOwner('business', BUSINESS, principal(TEAM_MEMBER))).toBe(false);
  });

  it('scopes the owner permission to this listing and no other', async () => {
    // The platform-wide derivation that would let an Owner of one business
    // reply to another's reviews is precisely what the scoped form prevents.
    const other = '99999999-2222-4333-8444-555555555555';
    const { registry, businesses, rbac } = build();
    businesses.put(businessRow({ id: BUSINESS, status: 'published' }));
    businesses.put(businessRow({ id: other, status: 'published', slug: 'other' }));
    rbac.allow(TEAM_MEMBER, 'permission.business.edit', BUSINESS);

    expect(await registry.canActAsOwner('business', BUSINESS, principal(TEAM_MEMBER))).toBe(true);
    expect(await registry.canActAsOwner('business', other, principal(TEAM_MEMBER))).toBe(false);
  });

  it('names the listing for a notification, and answers null for one that is gone', async () => {
    const { registry, businesses } = build();
    businesses.put(businessRow({ id: BUSINESS, name: 'Blue Bottle' }));

    expect(await registry.displayName('business', BUSINESS)).toBe('Blue Bottle');
    expect(await registry.displayName('business', OUTSIDER)).toBeNull();
  });
});

describe('ProductSubjectContributor', () => {
  it('claims the product subject type', () => {
    const { registry } = build();
    expect(registry.claimed()).toContain('product');
  });

  it('shows a live product on a published listing', async () => {
    const { registry, businesses, products } = build();
    businesses.put(businessRow({ id: BUSINESS, status: 'published' }));
    products.put(productRow({ id: PRODUCT, businessId: BUSINESS, status: 'active' }));

    expect(await registry.isVisible('product', PRODUCT, null)).toBe(true);
  });

  it('hides a live product whose listing is not published', async () => {
    // A product is only reachable through a listing that is.
    const { registry, businesses, products } = build();
    businesses.put(businessRow({ id: BUSINESS, status: 'suspended' }));
    products.put(productRow({ id: PRODUCT, businessId: BUSINESS, status: 'active' }));

    expect(await registry.isVisible('product', PRODUCT, null)).toBe(false);
  });

  it('hides a draft product from everybody except its catalogue manager', async () => {
    const { registry, businesses, products, rbac } = build();
    businesses.put(businessRow({ id: BUSINESS, status: 'published' }));
    products.put(productRow({ id: PRODUCT, businessId: BUSINESS, status: 'draft' }));
    rbac.allow(TEAM_MEMBER, 'permission.product.manage', BUSINESS);

    expect(await registry.isVisible('product', PRODUCT, principal(OUTSIDER))).toBe(false);
    expect(await registry.isVisible('product', PRODUCT, principal(TEAM_MEMBER))).toBe(true);
  });

  it('scopes the owner permission to the *business*, not the product', async () => {
    // Feature map §38's ladder gives Marketing the product catalogue without
    // giving it the listing, and there is no such thing as being Marketing for
    // one coffee mug.
    const { registry, businesses, products, rbac } = build();
    businesses.put(businessRow({ id: BUSINESS, status: 'published' }));
    products.put(productRow({ id: PRODUCT, businessId: BUSINESS, status: 'active' }));

    rbac.allow(TEAM_MEMBER, 'permission.product.manage', PRODUCT);
    expect(await registry.canActAsOwner('product', PRODUCT, principal(TEAM_MEMBER))).toBe(false);

    rbac.allow(TEAM_MEMBER, 'permission.product.manage', BUSINESS);
    expect(await registry.canActAsOwner('product', PRODUCT, principal(TEAM_MEMBER))).toBe(true);
  });

  it('does not confuse the listing permission with the catalogue one', async () => {
    // `permission.business.edit` is the listing's; a person who may edit hours
    // is not thereby a product's owner.
    const { registry, businesses, products, rbac } = build();
    businesses.put(businessRow({ id: BUSINESS, status: 'published' }));
    products.put(productRow({ id: PRODUCT, businessId: BUSINESS, status: 'active' }));
    rbac.allow(TEAM_MEMBER, 'permission.business.edit', BUSINESS);

    expect(await registry.canActAsOwner('product', PRODUCT, principal(TEAM_MEMBER))).toBe(false);
  });

  it('names the product for a notification', async () => {
    const { registry, products } = build();
    products.put(productRow({ id: PRODUCT, name: 'House Blend' }));
    expect(await registry.displayName('product', PRODUCT)).toBe('House Blend');
  });
});
