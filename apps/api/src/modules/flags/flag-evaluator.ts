/**
 * Resolving one flag for one caller — the whole of `FLAG-1`'s decision logic,
 * as a pure function.
 *
 * Pure and separate from `FlagsService` because the rules here are the thing
 * that has to be right, and they are a statement about targeting and states,
 * not about Redis or PostgreSQL. The service's job is to *find* the record; this
 * decides what it means.
 *
 * **States** (feature map §37 names them; the semantics are ADR-015):
 *
 * | state      | on when                                                        |
 * |------------|----------------------------------------------------------------|
 * | `disabled` | never                                                          |
 * | `enabled`  | targeting matches                                              |
 * | `beta`     | targeting matches **and** the caller is in `targeting.cohort`   |
 * | `rollout`  | targeting matches **and** the caller's bucket < `rolloutPct`    |
 *
 * **Targeting** is AND across dimensions, OR within one. An absent dimension
 * constrains nothing; a present dimension the context cannot answer *fails*.
 * That last rule is the important one and it is deny-by-default (CLAUDE.md,
 * Security): a flag restricted to `countries: ['US']` must be off for a caller
 * whose country is unknown, or every anonymous request would receive a feature
 * that is regionally gated for a legal reason.
 *
 * `beta` and `rollout` are off for an anonymous caller for the same reason:
 * there is no id to look up in a cohort or to hash, and "no identity" is not a
 * membership.
 */

import type { FlagContext, FlagRecord, FlagTargeting } from '@jeiger/contracts';

import { isInRollout } from './rollout.js';

/** Resolve one flag. `key` participates in the rollout hash, so it is required. */
export function evaluateFlag(key: string, record: FlagRecord, context: FlagContext): boolean {
  if (record.state === 'disabled') return false;
  if (!matchesTargeting(record.targeting, context)) return false;

  switch (record.state) {
    case 'enabled':
      return true;
    case 'beta':
      return context.userId !== undefined && includesId(record.targeting.cohort, context.userId);
    case 'rollout':
      return context.userId !== undefined && isInRollout(context.userId, key, record.rolloutPct);
  }
}

/**
 * Does the caller satisfy every dimension the rule constrains?
 *
 * Written as an explicit list rather than a loop over the object's keys: the
 * dimensions are not uniform — three of them match a *set* the caller belongs
 * to rather than a single value — and a generic walk would either mis-handle
 * those or need a per-key table, which is this list with extra indirection.
 */
export function matchesTargeting(targeting: FlagTargeting, context: FlagContext): boolean {
  return (
    matchesValue(targeting.countries, context.country, 'exact') &&
    matchesValue(targeting.cities, context.city, 'fold') &&
    matchesValue(targeting.userTypes, context.userType, 'exact') &&
    matchesValue(targeting.businessCategories, context.businessCategory, 'fold') &&
    matchesValue(targeting.plans, context.planId, 'exact') &&
    matchesValue(targeting.devices, context.device, 'fold') &&
    matchesValue(targeting.platforms, context.platform, 'exact') &&
    matchesAny(targeting.groups, context.groupIds) &&
    matchesAny(targeting.networks, context.networkIds) &&
    matchesValue(targeting.brands, context.brandId, 'exact') &&
    // TASK-092g · unanswered (undefined) does not match, like every dimension.
    (targeting.earlyAccess === undefined || context.earlyAccess === true)
  );
}

/**
 * `cohort` is checked in {@link evaluateFlag} rather than here.
 *
 * It is the `beta` state's audience, not a filter on the other three: a flag at
 * `rollout 10%` with a cohort list should roll out to 10% of everyone, not to
 * 10% of the cohort. Treating it as a targeting dimension would silently make
 * every cohorted flag invisible outside the cohort.
 */
function includesId(list: readonly string[] | undefined, value: string): boolean {
  return list !== undefined && list.includes(value);
}

type Comparison = 'exact' | 'fold';

/** One dimension matched against a single context value. */
function matchesValue(
  allowed: readonly string[] | undefined,
  value: string | undefined,
  comparison: Comparison,
): boolean {
  if (allowed === undefined) return true;
  if (value === undefined) return false;

  if (comparison === 'exact') return allowed.includes(value);

  const folded = fold(value);
  return allowed.some((candidate) => fold(candidate) === folded);
}

/**
 * One dimension matched against a set the caller belongs to (groups, networks).
 *
 * Membership, so any overlap is a match: a user in three groups matches a rule
 * naming one of them.
 */
function matchesAny(
  allowed: readonly string[] | undefined,
  values: readonly string[] | undefined,
): boolean {
  if (allowed === undefined) return true;
  if (values === undefined || values.length === 0) return false;
  return values.some((value) => allowed.includes(value));
}

/**
 * Case- and whitespace-insensitive comparison for the free-text dimensions.
 *
 * City, business category and device have no closed vocabulary — a geocoder, an
 * editable taxonomy and whatever a client reports — so "Austin" typed into the
 * flag manager has to match "austin" arriving from the geocoder. Country codes,
 * plan ids, platforms and user types are all closed and validated on the way
 * in, so they compare exactly.
 */
function fold(value: string): string {
  return value.trim().toLocaleLowerCase('en-US');
}
