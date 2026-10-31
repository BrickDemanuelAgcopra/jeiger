/**
 * Every route the plan holder reaches asks who the caller is first, swept over
 * the shipped router (ADR-176, TASK-198b; ADR-177, TASK-217; PRD §12 q543,
 * q868).
 *
 * With `business_plan_holder` on, a business-audience `@Requires()` on a
 * business or organization route reads **the owner's** plans; with
 * `organizer_plan_holder` on, an organizer-audience one on a group or network
 * route reads **the Primary Organizer's** or **the founder's**. That is only
 * safe when something else decides that this caller may act for that subject,
 * so this file holds three rules over every route Nest instantiated:
 *
 * 1. **A route about a subject, gated on a key of that subject's audience,
 *    carries its subject guard** (`@WithBusinessCategoryContext()` for
 *    `:businessId`, `@WithOrganizationContext()` for `:organizationId`,
 *    `@WithGroupContext()` for `:groupId`, `@WithNetworkContext()` for
 *    `:networkId`). Without it the holder is never written and the route
 *    quietly keeps reading the caller's plans.
 * 2. **A route whose subject guard writes the holder checks the caller at that
 *    subject**: a `@RequiresPermission(…, { scopeParam })` naming the same
 *    route parameter, or an entry in `OWNERSHIP_CHECKED_IN_SERVICE` naming the
 *    service method that checks ownership itself. `RequiresGuard` runs that
 *    scoped check before the pipeline whenever the holder applies.
 * 3. **`GET /me/can` checks exactly the permissions these routes require.**
 *    `BUSINESS_KEY_PERMISSIONS`, `GROUP_KEY_PERMISSIONS` and
 *    `NETWORK_KEY_PERMISSIONS` must equal what the `:businessId`, `:groupId`
 *    and `:networkId` routes declare, key by key, so the console and the route
 *    agree on who may see the subject's answer.
 *
 * A route's subject is the parameter that comes **first** in its path:
 * `organizations/:organizationId/location-groups/:groupId` is about the
 * organization, and `networks/:networkId/groups/:groupId` about the network.
 */

import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FEATURE_KEY_META, type FeatureAudience, type FeatureKey } from '@jeiger/contracts';

import { createApp } from '../src/bootstrap.js';
import { BusinessCategoryContextGuard } from '../src/modules/business/category-context.guard.js';
import { OrganizationContextGuard } from '../src/modules/business/organizations/organization-context.guard.js';
import { BUSINESS_KEY_PERMISSIONS } from '../src/modules/entitlement/can/business-subject.js';
import {
  GROUP_KEY_PERMISSIONS,
  NETWORK_KEY_PERMISSIONS,
} from '../src/modules/entitlement/can/organizer-subject.js';
import {
  GroupContextGuard,
  NetworkContextGuard,
} from '../src/modules/group/organizer-context.guard.js';
import { label, requiredKeys, sweepRoutes, type SweptRoute } from './support/route-sweep.js';

/**
 * Routes whose subject guard writes the holder and whose **service** checks
 * the caller's ownership instead of a scoped `@RequiresPermission`, keyed by
 * `label(route)`, naming that service method. None today: every one of the
 * routes carries the scoped permission. An entry must name a route that exists
 * and lacks the scoped permission, so a stale one fails.
 */
const OWNERSHIP_CHECKED_IN_SERVICE: Readonly<Record<string, string>> = {};

interface Subject {
  readonly param: string;
  readonly guard: unknown;
  /** The holder's audience: only a key sold to it is read from the holder. */
  readonly audience: FeatureAudience;
  /** `GET /me/can`'s table for this parameter; organizations have none (no `organizationId` there). */
  readonly permissions?: Readonly<Partial<Record<FeatureKey, readonly string[]>>>;
}

const SUBJECTS: readonly Subject[] = [
  {
    param: 'businessId',
    guard: BusinessCategoryContextGuard,
    audience: 'business',
    permissions: BUSINESS_KEY_PERMISSIONS,
  },
  { param: 'organizationId', guard: OrganizationContextGuard, audience: 'business' },
  {
    param: 'groupId',
    guard: GroupContextGuard,
    audience: 'organizer',
    permissions: GROUP_KEY_PERMISSIONS,
  },
  {
    param: 'networkId',
    guard: NetworkContextGuard,
    audience: 'organizer',
    permissions: NETWORK_KEY_PERMISSIONS,
  },
];

const keysOf = (route: SweptRoute, audience: FeatureAudience): readonly FeatureKey[] =>
  requiredKeys(route).filter((key) => FEATURE_KEY_META[key].audience.includes(audience));

/** The subject parameter that comes first in the path, if any. */
const subjectOf = (route: SweptRoute): Subject | undefined =>
  SUBJECTS.map((subject) => ({ subject, at: route.path.indexOf(`:${subject.param}`) }))
    .filter(({ at }) => at >= 0)
    .toSorted((a, b) => a.at - b.at)[0]?.subject;

/** A route about a subject, gated on a key the subject's holder would answer. */
const heldBy = (route: SweptRoute): Subject | undefined => {
  const subject = subjectOf(route);
  return subject !== undefined && keysOf(route, subject.audience).length > 0 ? subject : undefined;
};

/** `key → sorted permissions`, so two tables compare whatever order they were built in. */
const asTable = (entries: Iterable<[string, Iterable<string>]>) =>
  Object.fromEntries(
    [...entries]
      .map(([key, permissions]) => [key, [...permissions].toSorted()] as const)
      .toSorted(([a], [b]) => a.localeCompare(b)),
  );

describe('the plan holder reaches only routes that check the caller (ADR-176, ADR-177)', () => {
  let app: INestApplication;
  let routes: SweptRoute[];

  beforeAll(async () => {
    app = await createApp();
    routes = sweepRoutes(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it('found the business-audience routes, so a green sweep means something', () => {
    // 68 when TASK-198b listed them; the floor only proves the walk found them.
    const business = routes.filter((route) => keysOf(route, 'business').length > 0);
    expect(business.length).toBeGreaterThanOrEqual(60);
  });

  it('found the organizer-audience group and network routes ADR-177 lists', () => {
    // 11 when TASK-217 listed them: branding, 2 + 2 sponsors, 4 dues, 2 analytics exports.
    const organizer = routes.filter((route) => heldBy(route)?.audience === 'organizer');
    expect(organizer.length).toBeGreaterThanOrEqual(11);
  });

  it('puts the subject guard on every route a holder would answer', () => {
    const missing = routes
      .filter((route) => {
        const subject = heldBy(route);
        return subject !== undefined && !route.guards.includes(subject.guard);
      })
      .map(label);

    expect(missing).toEqual([]);
  });

  it('checks the caller at the subject on every route the holder reaches', () => {
    const unchecked = routes
      .filter((route) => {
        const subject = heldBy(route);
        if (subject === undefined || !route.guards.includes(subject.guard)) return false;
        const scoped = route.permissions.length > 0 && route.scopeParam === subject.param;
        return !scoped && OWNERSHIP_CHECKED_IN_SERVICE[label(route)] === undefined;
      })
      .map(label);

    expect(unchecked).toEqual([]);
  });

  it('keeps no stale entry in OWNERSHIP_CHECKED_IN_SERVICE', () => {
    for (const name of Object.keys(OWNERSHIP_CHECKED_IN_SERVICE)) {
      const route = routes.find((candidate) => label(candidate) === name);
      expect(route, name).toBeDefined();
      expect(route?.scopeParam, `${name} has a scoped permission now`).toBeUndefined();
    }
  });

  for (const subject of SUBJECTS) {
    const { permissions } = subject;
    if (permissions === undefined) continue;

    it(`has GET /me/can check exactly the permissions the :${subject.param} routes require`, () => {
      const derived = new Map<FeatureKey, Set<string>>();
      for (const route of routes) {
        if (heldBy(route) !== subject) continue;
        for (const key of keysOf(route, subject.audience)) {
          const required = derived.get(key) ?? new Set<string>();
          for (const permission of route.permissions) required.add(permission);
          derived.set(key, required);
        }
      }

      expect(asTable(Object.entries(permissions) as [string, string[]][])).toEqual(
        asTable(derived),
      );
    });
  }
});
