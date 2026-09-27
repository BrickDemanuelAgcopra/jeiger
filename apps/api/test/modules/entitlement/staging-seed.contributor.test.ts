/**
 * `EntitlementStagingSeedContributor` — the staging matrix (TASK-057/092d).
 *
 * Three properties: every catalogued key the audience can hold is granted at
 * its **most permissive legal value** (never a guessed number), a missing plan
 * is reported deferred rather than failing the seed, and a rerun is idempotent
 * because `already_subscribed` — and only that refusal — is swallowed.
 */

import { describe, expect, it, vi } from 'vitest';
import { FEATURE_KEYS, FEATURE_KEY_META, STAGING_ACCOUNTS } from '@jeiger/contracts';

import { StagingSeedLedger } from '../../../src/infra/staging-seed/staging-seed.ledger.js';
import { PlanRejectedError } from '../../../src/modules/entitlement/plans/plan.service.js';
import {
  EntitlementStagingSeedContributor,
  SEED_PLAN_KIND,
} from '../../../src/modules/entitlement/staging-seed.contributor.js';
import { SEED_ACCOUNT_KIND } from '../../../src/modules/identity/staging-seed.contributor.js';
import { argOf } from '../monetization/support/mock-args.js';

const PLANS = [
  { id: 'p-free', slug: 'free' },
  { id: 'p-page', slug: 'free_page' },
  { id: 'p-org', slug: 'organizer_starter' },
];

function build(plans = PLANS) {
  const registry = { register: vi.fn() };
  const service = {
    setEntitlements: vi.fn(
      async (
        _planId: string,
        _cells: readonly { featureKey: string; value: unknown }[],
        _actor: null,
      ) => undefined,
    ),
    subscribe: vi.fn(async () => undefined),
  };
  const planRows = {
    findOne: vi.fn(
      async ({ where }: { where: { slug: string } }) =>
        plans.find((plan) => plan.slug === where.slug) ?? null,
    ),
    find: vi.fn(async () => plans),
  };
  const subscriptions = { count: vi.fn(async () => 6) };
  const contributor = new EntitlementStagingSeedContributor(
    registry as never,
    service as never,
    planRows as never,
    subscriptions as never,
  );
  const ledger = new StagingSeedLedger();
  for (const account of STAGING_ACCOUNTS)
    ledger.put(SEED_ACCOUNT_KIND, account.key, `u-${account.key}`);
  return { contributor, registry, service, planRows, ledger };
}

describe('EntitlementStagingSeedContributor', () => {
  it('registers itself after the accounts', () => {
    const h = build();
    h.contributor.onModuleInit();
    expect(h.registry.register).toHaveBeenCalledWith(h.contributor);
    expect(h.contributor.needs).toEqual([SEED_ACCOUNT_KIND]);
  });

  it('grants each audience its keys at the most permissive value', async () => {
    const h = build();
    const outcome = await h.contributor.seed(h.ledger);
    const calls = h.service.setEntitlements.mock.calls;
    expect(calls.map((call) => call[0])).toEqual(['p-free', 'p-page', 'p-org']);
    for (const [, cells] of calls) {
      for (const cell of cells) {
        const kind = FEATURE_KEY_META[cell.featureKey as (typeof FEATURE_KEYS)[number]].kind;
        const expected =
          kind === 'boolean'
            ? true
            : kind === 'limit'
              ? { limit: null }
              : { limit: null, period: 'monthly' };
        expect(cell.value, cell.featureKey).toEqual(expected);
      }
    }
    const total = calls.reduce((sum, call) => sum + call[1].length, 0);
    expect(outcome.written).toMatchObject({ entitlements: total });
    // Every plan is published by slug for the fee fixtures.
    expect(h.ledger.get(SEED_PLAN_KIND, 'free_page')).toBe('p-page');
  });

  it('subscribes the organizer accounts, swallowing only already_subscribed', async () => {
    const h = build();
    h.service.subscribe
      .mockRejectedValueOnce(new PlanRejectedError('already_subscribed', 'x'))
      .mockResolvedValue(undefined);
    const outcome = await h.contributor.seed(h.ledger);
    const attempts = h.service.subscribe.mock.calls.length;
    expect(attempts).toBeGreaterThan(0);
    expect(outcome.written).toMatchObject({ user_subscriptions: attempts - 1 });
    expect(argOf(h.service.subscribe, 0)).toMatchObject({
      planId: 'p-org',
      status: 'active',
      store: 'admin',
    });

    const failing = build();
    failing.service.subscribe.mockRejectedValueOnce(new PlanRejectedError('unknown_plan', 'x'));
    await expect(failing.contributor.seed(failing.ledger)).rejects.toBeInstanceOf(
      PlanRejectedError,
    );
    const broken = build();
    broken.service.subscribe.mockRejectedValueOnce(new Error('db down'));
    await expect(broken.contributor.seed(broken.ledger)).rejects.toThrow('db down');
  });

  it('defers a plan that does not exist and subscribes nobody without the organizer plan', async () => {
    const h = build([{ id: 'p-free', slug: 'free' }]);
    const outcome = await h.contributor.seed(h.ledger);
    expect(outcome.deferred).toHaveProperty('entitlements:free_page');
    expect(outcome.deferred).toHaveProperty('entitlements:organizer_starter');
    expect(outcome.deferred).toHaveProperty('plans');
    expect(outcome.written).toMatchObject({ user_subscriptions: 0 });
    expect(h.service.subscribe).not.toHaveBeenCalled();
  });
});
