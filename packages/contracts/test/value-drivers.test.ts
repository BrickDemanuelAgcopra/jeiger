import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  AdServeResponseSchema,
  AdminCreateConsumableSkuSchema,
  CreateSubscriptionInputSchema,
  FlagTargetingSchema,
  SUPPORT_REQUEST_STATUSES,
  SUPPORT_REQUEST_TRANSITIONS,
  adFreeConversionRate,
  compareSupportQueue,
  isFeatureKey,
  supportDueAt,
  supportTransitionAllowed,
  type SupportQueueEntry,
} from '../src/index.js';

const at = (iso: string) => new Date(iso);

describe('adFreeConversionRate', () => {
  it('is blank, never zero, when nothing was served', () => {
    expect(adFreeConversionRate(0, 0)).toBeNull();
    expect(adFreeConversionRate(3, 0)).toBeNull();
  });

  it('divides upgrades by impressions', () => {
    expect(adFreeConversionRate(1, 200)).toBe(0.005);
    expect(adFreeConversionRate(0, 10)).toBe(0);
  });
});

describe('the serve and checkout wire shapes', () => {
  it('a serve answers a prompt or null', () => {
    expect(
      AdServeResponseSchema.safeParse({ units: [], adFree: false, upgradePrompt: null }).success,
    ).toBe(true);
    expect(
      AdServeResponseSchema.safeParse({
        units: [],
        adFree: false,
        upgradePrompt: { promptId: 'a'.repeat(22), expiresAt: '2026-09-27T00:00:00.000Z' },
      }).success,
    ).toBe(true);
    expect(
      AdServeResponseSchema.safeParse({
        units: [],
        adFree: false,
        upgradePrompt: { promptId: 'short', expiresAt: '2026-09-27T00:00:00.000Z' },
      }).success,
    ).toBe(false);
  });

  it('a checkout may carry a prompt id of the minted shape', () => {
    const planId = '00000000-0000-4000-8000-000000000001';
    expect(
      CreateSubscriptionInputSchema.safeParse({ planId, adPromptId: 'b'.repeat(22) }).success,
    ).toBe(true);
    expect(
      CreateSubscriptionInputSchema.safeParse({ planId, adPromptId: 'not a prompt' }).success,
    ).toBe(false);
  });
});

describe('support tiers', () => {
  const entry = (
    id: string,
    tier: SupportQueueEntry['tier'],
    created: string,
    due: string | null = null,
  ): SupportQueueEntry => ({
    id,
    tier,
    createdAt: at(created),
    dueAt: due === null ? null : at(due),
  });

  it('routes a priority request ahead of an older standard one', () => {
    const queue = [
      entry('s-old', 'standard', '2026-09-01T00:00:00Z', '2026-09-01T01:00:00Z'),
      entry('p-new', 'priority', '2026-09-20T00:00:00Z'),
    ].toSorted(compareSupportQueue);
    expect(queue.map((item) => item.id)).toEqual(['p-new', 's-old']);
  });

  it('within a tier: earliest deadline, none last, then oldest', () => {
    const queue = [
      entry('none-old', 'standard', '2026-09-01T00:00:00Z'),
      entry('due-late', 'standard', '2026-09-03T00:00:00Z', '2026-09-05T00:00:00Z'),
      entry('due-soon', 'standard', '2026-09-04T00:00:00Z', '2026-09-04T02:00:00Z'),
      entry('none-new', 'standard', '2026-09-02T00:00:00Z'),
    ].toSorted(compareSupportQueue);
    expect(queue.map((item) => item.id)).toEqual(['due-soon', 'due-late', 'none-old', 'none-new']);
  });

  it('is a total order: antisymmetric, and every priority entry precedes every standard one', () => {
    const arbitraryEntry = fc.record({
      id: fc.uuid(),
      tier: fc.constantFrom('priority' as const, 'standard' as const),
      createdAt: fc.date({
        min: at('2026-01-01T00:00:00Z'),
        max: at('2027-01-01T00:00:00Z'),
        noInvalidDate: true,
      }),
      dueAt: fc.option(
        fc.date({
          min: at('2026-01-01T00:00:00Z'),
          max: at('2027-01-01T00:00:00Z'),
          noInvalidDate: true,
        }),
        { nil: null },
      ),
    });
    fc.assert(
      fc.property(fc.array(arbitraryEntry, { maxLength: 30 }), (entries) => {
        const sorted = entries.toSorted(compareSupportQueue);
        const firstStandard = sorted.findIndex((item) => item.tier === 'standard');
        if (firstStandard >= 0) {
          expect(sorted.slice(firstStandard).every((item) => item.tier === 'standard')).toBe(true);
        }
        for (const a of entries) {
          for (const b of entries) {
            expect(
              Math.sign(compareSupportQueue(a, b)) + Math.sign(compareSupportQueue(b, a)),
            ).toBe(0);
          }
        }
      }),
    );
  });

  it('a deadline exists only where the tier has hours', () => {
    const filed = at('2026-09-26T10:00:00Z');
    expect(supportDueAt(filed, 'priority', { priority: 4, standard: null })?.toISOString()).toBe(
      '2026-09-26T14:00:00.000Z',
    );
    expect(supportDueAt(filed, 'standard', { priority: 4, standard: null })).toBeNull();
  });

  it('a closed request is final; nothing moves to where it already is', () => {
    for (const from of SUPPORT_REQUEST_STATUSES) {
      expect(supportTransitionAllowed(from, from)).toBe(false);
    }
    expect(SUPPORT_REQUEST_TRANSITIONS.closed).toEqual([]);
    expect(supportTransitionAllowed('open', 'closed')).toBe(true);
    expect(supportTransitionAllowed('in_progress', 'open')).toBe(true);
  });
});

describe('early access', () => {
  it('is a catalogued feature key and a targeting dimension that takes only true', () => {
    expect(isFeatureKey('early_access')).toBe(true);
    expect(FlagTargetingSchema.safeParse({ earlyAccess: true }).success).toBe(true);
    expect(FlagTargetingSchema.safeParse({ earlyAccess: false }).success).toBe(false);
  });
});

describe('boost SKUs', () => {
  const base = { code: 'spot-3h', quantity: 1, expiryDays: null };

  it('a Spotlight pack may carry its own duration and multiplier', () => {
    const parsed = AdminCreateConsumableSkuSchema.parse({
      ...base,
      kind: 'spotlight',
      boost: { minutes: 180, multiplier: 1.5 },
    });
    expect(parsed.boost).toEqual({ minutes: 180, multiplier: 1.5 });
    expect(AdminCreateConsumableSkuSchema.parse({ ...base, kind: 'spotlight' }).boost).toBeNull();
  });

  it('refuses boost terms on anything but a Spotlight, and a multiplier that boosts nothing', () => {
    expect(
      AdminCreateConsumableSkuSchema.safeParse({
        ...base,
        kind: 'superswipe',
        boost: { minutes: 60, multiplier: 2 },
      }).success,
    ).toBe(false);
    expect(
      AdminCreateConsumableSkuSchema.safeParse({
        ...base,
        kind: 'spotlight',
        boost: { minutes: 60, multiplier: 1 },
      }).success,
    ).toBe(false);
  });
});
