/**
 * What a `plan` denial points at (`PLAN-2`, PDD §6 `deny('plan', ent.upgradePath)`).
 *
 * A pure function, so the rule is testable without a database — which matters
 * because the rule has two halves and the interesting one is that the
 * administrator's own ladder beats the price list.
 */

import { describe, expect, it } from 'vitest';

import {
  chooseUpgradePath,
  type UpgradeCandidate,
} from '../../../src/modules/entitlement/matrix/upgrade-path.js';

function plan(
  id: string,
  slug: string,
  priceAmount: number | null,
  upgradePath: string | null = null,
): UpgradeCandidate {
  return { id, slug, priceAmount, upgradePath };
}

/** Free → Plus → Boost → Premium, as an administrator would wire it. */
const FREE = plan('p0', 'free', 0, 'p1');
const PLUS = plan('p1', 'plus', 500, 'p2');
const BOOST = plan('p2', 'boost', 900, 'p3');
const PREMIUM = plan('p3', 'premium', 1_500, null);

const LADDER = new Map([FREE, PLUS, BOOST, PREMIUM].map((entry) => [entry.id, entry]));

describe('chooseUpgradePath', () => {
  it('answers nothing when no plan grants the capability', () => {
    // The shipped state: `entitlements` is empty, so a denial names no plan
    // rather than sending somebody to a checkout that grants nothing.
    expect(chooseUpgradePath(['p0'], [], LADDER)).toBeUndefined();
  });

  it('follows the administrator’s ladder from a held plan', () => {
    // Boost grants it, but Plus is the next rung — that is what the console
    // says to offer.
    expect(chooseUpgradePath(['p0'], [PLUS, BOOST, PREMIUM], LADDER)).toBe('plus');
  });

  it('walks past a rung that does not grant it', () => {
    expect(chooseUpgradePath(['p0'], [BOOST, PREMIUM], LADDER)).toBe('boost');
  });

  it('offers the nearest rung when the account holds several plans', () => {
    // Holding Free and Boost: Premium is one step from Boost, so it wins over
    // Plus, which is one step from Free but does not grant the key.
    expect(chooseUpgradePath(['p0', 'p2'], [PREMIUM], LADDER)).toBe('premium');
  });

  it('falls back to the cheapest granting plan when no ladder is configured', () => {
    const flat = new Map(
      [plan('a', 'ads', 3_000), plan('b', 'boost', 900), plan('c', 'premium', 1_500)].map(
        (entry) => [entry.id, entry],
      ),
    );

    expect(chooseUpgradePath([], [...flat.values()], flat)).toBe('boost');
  });

  it('sorts an unpriced draft last — it is the least useful thing to offer', () => {
    const draft = plan('d', 'draft_tier', null);
    const priced = plan('e', 'plus', 500);
    const byId = new Map([draft, priced].map((entry) => [entry.id, entry]));

    expect(chooseUpgradePath([], [draft, priced], byId)).toBe('plus');
  });

  it('breaks a price tie by slug, so the answer is stable across requests', () => {
    const first = plan('x', 'alpha', 500);
    const second = plan('y', 'beta', 500);
    const byId = new Map([first, second].map((entry) => [entry.id, entry]));

    expect(chooseUpgradePath([], [second, first], byId)).toBe('alpha');
    expect(chooseUpgradePath([], [first, second], byId)).toBe('alpha');
  });

  it('does not reorder the caller’s array', () => {
    const granting = [PREMIUM, PLUS];
    chooseUpgradePath([], granting, LADDER);
    expect(granting).toEqual([PREMIUM, PLUS]);
  });

  it('terminates on a circular ladder rather than looping inside a request', () => {
    // Nothing in the database prevents an administrator writing a cycle.
    const a = plan('a', 'a', 100, 'b');
    const b = plan('b', 'b', 200, 'a');
    const target = plan('c', 'c', 300, null);
    const byId = new Map([a, b, target].map((entry) => [entry.id, entry]));

    expect(chooseUpgradePath(['a'], [target], byId)).toBe('c');
  });

  it('ignores a held plan that is no longer active', () => {
    // A retired plan is not in `byId`, so the ladder simply starts nowhere and
    // the price fallback answers.
    expect(chooseUpgradePath(['retired-plan'], [PREMIUM], LADDER)).toBe('premium');
  });
});
