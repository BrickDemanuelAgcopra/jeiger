import { describe, expect, it } from 'vitest';
import {
  allow,
  CanQuerySchema,
  CanResponseSchema,
  DecisionSchema,
  DENY_REASONS,
  deny,
} from '../src/entitlement.js';

describe('DENY_REASONS', () => {
  it('lists the six PDD §6 pipeline stages in the order they run', () => {
    // flag → geo → mode → entitlement(plan) → role → quota
    expect(DENY_REASONS).toEqual(['flag', 'geo', 'mode', 'plan', 'role', 'quota']);
  });
});

describe('DecisionSchema', () => {
  it('round-trips an allow with no entitlement', () => {
    expect(DecisionSchema.parse(allow())).toEqual({ allowed: true });
  });

  it('round-trips an allow carrying a quota entitlement', () => {
    const decision = allow({ limit: 5, remaining: 2, resetsAt: '2026-09-13T00:00:00Z' });
    expect(DecisionSchema.parse(decision)).toEqual(decision);
  });

  it('round-trips a plan denial with an upgrade path', () => {
    const decision = deny('plan', { upgradePath: 'premium-plus' });
    expect(DecisionSchema.parse(decision)).toEqual(decision);
  });

  it('round-trips a quota denial with a reset time', () => {
    const decision = deny('quota', { resetsAt: '2026-09-13T00:00:00Z' });
    expect(DecisionSchema.parse(decision)).toEqual(decision);
  });

  it('refuses a denial that does not say why', () => {
    expect(DecisionSchema.safeParse({ allowed: false }).success).toBe(false);
  });

  it('refuses an unknown deny reason', () => {
    expect(DecisionSchema.safeParse({ allowed: false, reason: 'vibes' }).success).toBe(false);
  });

  it('is strict — an unrecognised field is a rejection, not a silent strip', () => {
    const parsed = DecisionSchema.safeParse({ allowed: true, grantedBy: 'admin-override' });
    expect(parsed.success).toBe(false);
  });

  it('narrows on `allowed` so a denial always has a reason', () => {
    const decision = DecisionSchema.parse(deny('geo'));
    if (decision.allowed) {
      throw new Error('expected a denial');
    }
    expect(decision.reason).toBe('geo');
  });
});

describe('/me/can contract', () => {
  it('accepts a batch of known keys', () => {
    const query = CanQuerySchema.parse({ keys: ['event.create.date', 'rps.challenge'] });
    expect(query.keys).toHaveLength(2);
  });

  it('takes an optional businessId, and only a UUID (ADR-176)', () => {
    const businessId = '0f9c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f';
    expect(CanQuerySchema.parse({ keys: ['raq'], businessId }).businessId).toBe(businessId);
    expect(CanQuerySchema.safeParse({ keys: ['raq'], businessId: 'shop-1' }).success).toBe(false);
  });

  it('takes an optional groupId or networkId, and at most one subject (ADR-177)', () => {
    const id = '0f9c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f';
    expect(CanQuerySchema.parse({ keys: ['branding'], groupId: id }).groupId).toBe(id);
    expect(CanQuerySchema.parse({ keys: ['sponsors'], networkId: id }).networkId).toBe(id);
    expect(CanQuerySchema.safeParse({ keys: ['sponsors'], networkId: 'n-1' }).success).toBe(false);
    expect(
      CanQuerySchema.safeParse({ keys: ['branding'], groupId: id, businessId: id }).success,
    ).toBe(false);
  });

  it('rejects an empty batch and an unknown key', () => {
    expect(CanQuerySchema.safeParse({ keys: [] }).success).toBe(false);
    expect(CanQuerySchema.safeParse({ keys: ['event.create.wedding'] }).success).toBe(false);
  });

  it('keys the response by feature key', () => {
    const response = CanResponseSchema.parse({
      decisions: {
        'event.create.date': { allowed: false, reason: 'plan', upgradePath: 'premium' },
        'rps.challenge': { allowed: true },
      },
    });
    expect(response.decisions['rps.challenge']).toEqual({ allowed: true });
  });
});
