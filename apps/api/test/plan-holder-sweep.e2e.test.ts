/**
 * Every route the plan holder reaches asks who the caller is first, swept over
 * the shipped router (ADR-176, TASK-198b, PRD §12 q543, q868).
 *
 * With `business_plan_holder` on, a business-audience `@Requires()` on a
 * business or organization route reads **the owner's** plans. That is only
 * safe when something else decides that this caller may act for that subject,
 * so this file holds three rules over every route Nest instantiated:
 *
 * 1. **A business-audience route about a business or an organization carries
 *    its subject guard** (`@WithBusinessCategoryContext()` for `:businessId`,
 *    `@WithOrganizationContext()` for `:organizationId`). Without it the holder
 *    is never written and the route quietly keeps reading the caller's plans,
 *    the q543 refusal this task exists to end.
 * 2. **A route whose subject guard writes the holder checks the caller at that
 *    subject**: a `@RequiresPermission(…, { scopeParam })` naming the same
 *    route parameter, or an entry in `OWNERSHIP_CHECKED_IN_SERVICE` naming the
 *    service method that checks ownership itself. `RequiresGuard` runs that
 *    scoped check before the pipeline whenever the holder applies.
 * 3. **`GET /me/can?businessId=` checks exactly the permissions these routes
 *    require.** `BUSINESS_KEY_PERMISSIONS` must equal what the `:businessId`
 *    routes declare, key by key, so the dashboard and the route agree on who
 *    may see the business's answer.
 */

import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FEATURE_KEY_META, type FeatureKey } from '@jeiger/contracts';

import { createApp } from '../src/bootstrap.js';
import { BusinessCategoryContextGuard } from '../src/modules/business/category-context.guard.js';
import { OrganizationContextGuard } from '../src/modules/business/organizations/organization-context.guard.js';
import { BUSINESS_KEY_PERMISSIONS } from '../src/modules/entitlement/can/business-subject.js';
import { label, requiredKeys, sweepRoutes, type SweptRoute } from './support/route-sweep.js';

/**
 * Routes whose subject guard writes the holder and whose **service** checks
 * the caller's ownership instead of a scoped `@RequiresPermission`, keyed by
 * `label(route)`, naming that service method. None today: every one of the
 * routes carries the scoped permission. An entry must name a route that exists
 * and lacks the scoped permission, so a stale one fails.
 */
const OWNERSHIP_CHECKED_IN_SERVICE: Readonly<Record<string, string>> = {};

const SUBJECTS = [
  { param: 'businessId', guard: BusinessCategoryContextGuard },
  { param: 'organizationId', guard: OrganizationContextGuard },
] as const;

const businessKeysOf = (route: SweptRoute): readonly FeatureKey[] =>
  requiredKeys(route).filter((key) => FEATURE_KEY_META[key].audience.includes('business'));

/** `key → sorted permissions`, so two tables compare whatever order they were built in. */
const asTable = (entries: Iterable<[string, Iterable<string>]>) =>
  Object.fromEntries(
    [...entries]
      .map(([key, permissions]) => [key, [...permissions].toSorted()] as const)
      .toSorted(([a], [b]) => a.localeCompare(b)),
  );

const subjectOf = (route: SweptRoute) =>
  SUBJECTS.find((subject) => route.path.includes(`:${subject.param}`));

describe('the plan holder reaches only routes that check the caller (ADR-176)', () => {
  let app: INestApplication;
  let gated: SweptRoute[];

  beforeAll(async () => {
    app = await createApp();
    gated = sweepRoutes(app).filter((route) => businessKeysOf(route).length > 0);
  });

  afterAll(async () => {
    await app.close();
  });

  it('found the business-audience routes, so a green sweep means something', () => {
    // 68 when TASK-198b listed them; the floor only proves the walk found them.
    expect(gated.length).toBeGreaterThanOrEqual(60);
  });

  it('puts the subject guard on every business-audience route about a business or organization', () => {
    const missing = gated
      .filter((route) => {
        const subject = subjectOf(route);
        return subject !== undefined && !route.guards.includes(subject.guard);
      })
      .map(label);

    expect(missing).toEqual([]);
  });

  it('checks the caller at the subject on every route the holder reaches', () => {
    const unchecked = gated
      .filter((route) => {
        const subject = subjectOf(route);
        if (subject === undefined || !route.guards.includes(subject.guard)) return false;
        const scoped = route.permissions.length > 0 && route.scopeParam === subject.param;
        return !scoped && OWNERSHIP_CHECKED_IN_SERVICE[label(route)] === undefined;
      })
      .map(label);

    expect(unchecked).toEqual([]);
  });

  it('keeps no stale entry in OWNERSHIP_CHECKED_IN_SERVICE', () => {
    for (const name of Object.keys(OWNERSHIP_CHECKED_IN_SERVICE)) {
      const route = gated.find((candidate) => label(candidate) === name);
      expect(route, name).toBeDefined();
      expect(route?.scopeParam, `${name} has a scoped permission now`).toBeUndefined();
    }
  });

  it('has GET /me/can check exactly the permissions the business routes require', () => {
    const derived = new Map<FeatureKey, Set<string>>();
    for (const route of gated) {
      if (subjectOf(route)?.param !== 'businessId') continue;
      for (const key of businessKeysOf(route)) {
        const permissions = derived.get(key) ?? new Set<string>();
        for (const permission of route.permissions) permissions.add(permission);
        derived.set(key, permissions);
      }
    }

    expect(asTable(Object.entries(BUSINESS_KEY_PERMISSIONS) as [string, string[]][])).toEqual(
      asTable(derived),
    );
  });
});
