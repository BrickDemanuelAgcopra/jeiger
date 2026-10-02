/**
 * The creative engine (P101g · `ADS-3`; ADR-145): who moves a variant, the
 * template vocabulary, filling a template per location, and the card's
 * creative.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AD_CREATIVE_VARIANT_ACTORS,
  AD_CREATIVE_VARIANT_EDITABLE,
  AD_CREATIVE_VARIANT_STATUSES,
  AD_CREATIVE_VARIANT_TRANSITIONS,
  AdCreativeDecisionSchema,
  AdCreativeVariantWriteSchema,
  AdTrackingSchema,
  AdUnitSchema,
  canTransitionVariant,
  creativeTextProblems,
  dynamicTokensOf,
  fillDynamicCreative,
  variantSubmitTarget,
} from '../src/index.js';

const PARTNER = '00000000-0000-4000-8000-00000000000b';

describe('the variant machine', () => {
  it('lets only a partner take a co-branded variant to review, and only review approve one', () => {
    for (const actor of AD_CREATIVE_VARIANT_ACTORS) {
      expect(canTransitionVariant('awaiting_partner', 'in_review', actor)).toBe(
        actor === 'partner',
      );
      expect(canTransitionVariant('in_review', 'approved', actor)).toBe(
        actor === 'admin' || actor === 'system',
      );
    }
    expect(canTransitionVariant('draft', 'approved', 'advertiser')).toBe(false);
    expect(canTransitionVariant('awaiting_partner', 'approved', 'partner')).toBe(false);
  });

  it('sends a co-branded draft to its partner and any other to review', () => {
    expect(variantSubmitTarget('co_branded')).toBe('awaiting_partner');
    expect(variantSubmitTarget('dynamic')).toBe('in_review');
    expect(variantSubmitTarget('standard')).toBe('in_review');
  });

  it('lets the partner withdraw consent from an approved variant, and nothing leaves retired', () => {
    expect(canTransitionVariant('approved', 'retired', 'partner')).toBe(true);
    expect(canTransitionVariant('in_review', 'retired', 'partner')).toBe(true);
    expect(canTransitionVariant('draft', 'retired', 'partner')).toBe(false);
    expect(AD_CREATIVE_VARIANT_TRANSITIONS.retired).toEqual({});
  });

  it('makes every editable status one an edit can return to draft from', () => {
    for (const status of AD_CREATIVE_VARIANT_EDITABLE) {
      expect(status === 'draft' || canTransitionVariant(status, 'draft', 'advertiser')).toBe(true);
    }
    // And no other status can be edited back into a draft by the advertiser.
    for (const status of AD_CREATIVE_VARIANT_STATUSES) {
      if (AD_CREATIVE_VARIANT_EDITABLE.includes(status) || status === 'awaiting_partner') continue;
      expect(canTransitionVariant(status, 'draft', 'advertiser')).toBe(false);
    }
  });
});

describe('templates', () => {
  it('lists the tokens a text names', () => {
    expect(dynamicTokensOf('{{location.name}} in {{ location.city }}')).toEqual([
      'location.name',
      'location.city',
    ]);
  });

  it('demands a known token of a dynamic variant and none of any other', () => {
    expect(creativeTextProblems('dynamic', ['Visit {{location.name}}', ''])).toEqual([]);
    expect(creativeTextProblems('dynamic', ['Visit us', ''])).toEqual([
      { index: 0, problem: 'no_tokens' },
    ]);
    expect(creativeTextProblems('dynamic', ['{{location.owner}}', ''])).toEqual([
      { index: 0, problem: 'unknown_token' },
    ]);
    expect(creativeTextProblems('standard', ['Visit {{location.name}}', ''])).toEqual([
      { index: 0, problem: 'tokens_not_allowed' },
    ]);
    expect(creativeTextProblems('dynamic', ['{{location.name}}', 'open {{ late'])).toEqual([
      { index: 1, problem: 'unbalanced' },
    ]);
  });

  it('fills a template per location and cuts it to the field’s length', () => {
    expect(
      fillDynamicCreative(
        'Fresh at {{location.name}}, {{location.city}}',
        { name: 'Soho', city: 'London' },
        60,
      ),
    ).toBe('Fresh at Soho, London');
    expect(fillDynamicCreative('{{location.name}}', { name: 'x'.repeat(80), city: null }, 60)).toBe(
      `${'x'.repeat(59)}…`,
    );
  });

  it('serves nothing where a named field is missing, rather than printing a hole', () => {
    expect(
      fillDynamicCreative('Now in {{location.city}}', { name: 'Soho', city: null }, 60),
    ).toBeNull();
    expect(
      fillDynamicCreative('Now in {{location.city}}', { name: 'Soho', city: '  ' }, 60),
    ).toBeNull();
  });

  it('prints a listing’s own braces rather than filling them again', () => {
    expect(
      fillDynamicCreative('{{location.name}}', { name: '{{location.city}}', city: 'Leeds' }, 60),
    ).toBe('{{location.city}}');
  });

  it('never exceeds the field (property)', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 120 }),
        fc.option(fc.string({ maxLength: 120 }), { nil: null }),
        fc.integer({ min: 1, max: 140 }),
        (name, city, max) => {
          const filled = fillDynamicCreative(
            'At {{location.name}} — {{location.city}}',
            { name: `n${name}`, city },
            max,
          );
          if (filled === null) return;
          expect(filled.length).toBeLessThanOrEqual(max);
        },
      ),
    );
  });
});

describe('the wire', () => {
  const base = { headline: 'Hello', cta: 'view' } as const;

  it('requires a partner of a co-branded variant and refuses one on any other', () => {
    expect(AdCreativeVariantWriteSchema.safeParse({ ...base, kind: 'co_branded' }).success).toBe(
      false,
    );
    expect(
      AdCreativeVariantWriteSchema.safeParse({
        ...base,
        kind: 'co_branded',
        partnerBusinessId: PARTNER,
      }).success,
    ).toBe(true);
    expect(
      AdCreativeVariantWriteSchema.safeParse({
        ...base,
        kind: 'standard',
        partnerBusinessId: PARTNER,
      }).success,
    ).toBe(false);
  });

  it('asks a reviewer to say why a variant is rejected or retired', () => {
    expect(AdCreativeDecisionSchema.safeParse({ decision: 'approve' }).success).toBe(true);
    expect(AdCreativeDecisionSchema.safeParse({ decision: 'reject' }).success).toBe(false);
    expect(
      AdCreativeDecisionSchema.safeParse({ decision: 'retire', note: 'Trademark' }).success,
    ).toBe(true);
  });

  it('binds a template problem to its field', () => {
    const parsed = AdCreativeVariantWriteSchema.safeParse({
      ...base,
      kind: 'standard',
      body: 'Now at {{location.name}}',
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['body']);
  });

  it('carries a card’s creative and a unit’s co-brand only as the schema states', () => {
    const impressionId = 'A'.repeat(22);
    expect(
      AdTrackingSchema.safeParse({
        impressionId,
        creative: {
          headline: 'h',
          body: null,
          cta: 'view',
          coBrand: { businessId: PARTNER, name: 'P' },
        },
      }).success,
    ).toBe(true);
    expect(
      AdTrackingSchema.safeParse({ impressionId, creative: { headline: 'h', cta: 'view' } })
        .success,
    ).toBe(false);
    expect(AdUnitSchema.shape.coBrand.safeParse(undefined).success).toBe(true);
  });
});
