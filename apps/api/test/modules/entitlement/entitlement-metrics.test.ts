/**
 * PDD §17's deny-reason counter.
 *
 * Two things are asserted, and the second is the one that matters.
 *
 * **The labels are bounded by the pipeline itself.** `reason` can only be a
 * `DenyReason`, because the only thing handed to `record` is a `Decision` — so
 * there is no way to invent a seventh reason here without inventing one in
 * PDD §6, which `DENY_REASONS` closes.
 *
 * **Every exit of `decide` is counted.** `EntitlementResolver.resolve` returns
 * from nine places; the counter lives in the one-line wrapper around it for
 * exactly that reason, and the test drives the real resolver through an allow
 * and through each of the six denials rather than calling `record` directly.
 * A tenth `return` added by a later prompt is counted without anybody
 * remembering to count it.
 */

import { DENY_REASONS, type FeatureKey } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  ALLOWED_REASON,
  EntitlementMetrics,
} from '../../../src/modules/entitlement/can/entitlement-metrics.js';
import { EntitlementResolver } from '../../../src/modules/entitlement/can/entitlement-resolver.service.js';
import { METRICS } from '../../../src/telemetry/metrics.constants.js';
import { FakeMeter } from '../../support/fake-meter.js';

const FEATURE: FeatureKey = 'event.create.date';

/** Everything the pipeline needs, with each step's answer under the test's control. */
interface Steps {
  flag?: boolean;
  geo?: boolean;
  mode?: boolean;
  plan?: boolean;
  role?: boolean;
  quota?: boolean;
}

function resolverFor(steps: Steps = {}): { resolver: EntitlementResolver; meter: FakeMeter } {
  const answer = <T>(key: keyof Steps, value: T, fallback: T): T =>
    (steps[key] ?? true) ? value : fallback;

  const flags = { allowsFeature: async () => steps.flag ?? true };
  const geo = { eligible: async () => ({ eligible: steps.geo ?? true }) };
  const modes = { eligible: async () => ({ eligible: steps.mode ?? true }) };
  const matrix = {
    resolveKey: async () => ({
      granted: steps.plan ?? true,
      limit: null,
      period: (steps.quota ?? true) ? null : ('day' as const),
      upgradePath: undefined,
    }),
  };
  const rbac = { allows: () => steps.role ?? true };
  const quotas = {
    peek: async () =>
      answer(
        'quota',
        { allowed: true, limit: 5, remaining: 4, resetsAt: null },
        {
          allowed: false,
          limit: 5,
          remaining: 0,
          resetsAt: null,
        },
      ),
    consume: async () =>
      answer(
        'quota',
        { allowed: true, limit: 5, remaining: 4, resetsAt: null },
        {
          allowed: false,
          limit: 5,
          remaining: 0,
          resetsAt: null,
        },
      ),
  };

  const meter = new FakeMeter();
  const resolver = new EntitlementResolver(
    flags as never,
    geo as never,
    modes as never,
    matrix as never,
    rbac as never,
    quotas as never,
    new EntitlementMetrics(meter as never),
  );
  return { resolver, meter };
}

const context = {
  userId: '11111111-1111-4111-8111-111111111111',
  audience: 'consumer' as const,
  roles: [],
};

describe('EntitlementMetrics', () => {
  it('records an allow with no reason', async () => {
    const { resolver, meter } = resolverFor();

    await resolver.can(context, FEATURE);

    expect(meter.added).toEqual([
      {
        name: METRICS.entitlementDecisions.name,
        value: 1,
        attributes: { feature_key: FEATURE, decision: 'allow', reason: ALLOWED_REASON },
      },
    ]);
  });

  it.each([
    ['flag', { flag: false }],
    ['geo', { geo: false }],
    ['mode', { mode: false }],
    ['plan', { plan: false }],
    ['role', { role: false }],
    ['quota', { quota: false }],
  ] as const)('records a %s denial with that step as the reason', async (reason, steps) => {
    const { resolver, meter } = resolverFor(steps);

    const decision = await resolver.can(context, FEATURE, { consume: true });

    expect(decision.allowed).toBe(false);
    expect(meter.added[0]?.attributes).toEqual({
      feature_key: FEATURE,
      decision: 'deny',
      reason,
    });
  });

  it('can only ever record one of the seven PDD §6 values', async () => {
    // The labels are closed by construction, not by a list in this file: the
    // only input to `record` is a `Decision`, whose `reason` is `DenyReason`.
    const permitted = new Set<string>([...DENY_REASONS, ALLOWED_REASON]);
    const { resolver, meter } = resolverFor({ geo: false });

    await resolver.can(context, FEATURE);

    for (const measurement of meter.added) {
      expect(permitted).toContain(measurement.attributes['reason']);
    }
  });

  it('counts a decision exactly once, whichever entry point asked', async () => {
    const { resolver, meter } = resolverFor();

    // `can` delegates to `decide`; a second recording inside `can` would
    // double every number on the panel.
    await resolver.can(context, FEATURE);
    await resolver.decide(context, FEATURE);

    expect(meter.added).toHaveLength(2);
  });

  it('records every key of a batch peek', async () => {
    const { resolver, meter } = resolverFor();

    await resolver.canAll(context, [FEATURE, 'event.create.meetup']);

    expect(meter.added.map((m) => m.attributes['feature_key'])).toEqual([
      FEATURE,
      'event.create.meetup',
    ]);
  });
});
