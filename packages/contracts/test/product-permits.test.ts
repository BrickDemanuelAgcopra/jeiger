/**
 * `permitBlocks` — the permit rule (TASK-295 · `BIZ-12` D, PDD §8.15 D): which
 * required kinds stop a product being published today, read from the
 * business's permits for a seller kind and the product's for a product kind.
 */

import { describe, expect, it } from 'vitest';

import {
  blockingPermitKinds,
  formatPermit,
  isPermitLive,
  PERMIT_KIND_INFO,
  PERMIT_KINDS,
  PermitDecisionSchema,
  PermitFileSchema,
  permitBlocks,
  permitBlocksSentence,
  permitKindsAt,
  permitToday,
  ProductSchema,
  PublicPermitSchema,
  type PermitStanding,
} from '../src/index.js';

const TODAY = '2026-12-13';

const permit = (
  permitKind: PermitStanding['permitKind'],
  status: PermitStanding['status'],
  expiresOn = '2027-06-30',
): PermitStanding => ({ permitKind, status, expiresOn });

describe('the catalogue', () => {
  it('files FDA LTO and the Mayor’s permit per business, every other kind per product', () => {
    expect(permitKindsAt('business')).toEqual(['fda_lto', 'mayors_permit']);
    expect(permitKindsAt('product')).toEqual([
      'fda_cpr',
      'fda_cpn',
      'nmis_meat',
      'dti_ps_icc',
      'ntc_registration',
    ]);
    for (const kind of PERMIT_KINDS) {
      expect(PERMIT_KIND_INFO[kind].label.length).toBeGreaterThan(0);
      expect(PERMIT_KIND_INFO[kind].issuer.length).toBeGreaterThan(0);
    }
  });
});

describe('permitBlocks', () => {
  it('names a required kind with no permit at all as missing', () => {
    expect(permitBlocks(['fda_lto', 'fda_cpr'], [], [], TODAY)).toEqual({
      missing: ['fda_lto', 'fda_cpr'],
      expired: [],
    });
  });

  it('clears a kind with one approved, unexpired permit at its own level', () => {
    const blocks = permitBlocks(
      ['fda_lto', 'fda_cpr'],
      [permit('fda_lto', 'approved')],
      [permit('fda_cpr', 'approved')],
      TODAY,
    );
    expect(blocks).toEqual({ missing: [], expired: [] });
  });

  it('reads a seller kind from the business and a product kind from the product', () => {
    // An approved CPR filed on the business, or an LTO on the product, is not
    // where the rule looks.
    const blocks = permitBlocks(
      ['fda_lto', 'fda_cpr'],
      [permit('fda_cpr', 'approved')],
      [permit('fda_lto', 'approved')],
      TODAY,
    );
    expect(blocks.missing).toEqual(['fda_lto', 'fda_cpr']);
  });

  it('keeps a permit live through its expiry date and expired the day after', () => {
    expect(isPermitLive(permit('fda_cpr', 'approved', TODAY), TODAY)).toBe(true);
    expect(isPermitLive(permit('fda_cpr', 'approved', '2026-12-12'), TODAY)).toBe(false);
    expect(
      permitBlocks(['fda_cpr'], [], [permit('fda_cpr', 'approved', '2026-12-12')], TODAY),
    ).toEqual({ missing: [], expired: ['fda_cpr'] });
  });

  it('counts reviewing, rejected and cancelled permits as missing, never as clear', () => {
    for (const status of ['reviewing', 'rejected', 'cancelled'] as const) {
      expect(permitBlocks(['fda_cpr'], [], [permit('fda_cpr', status)], TODAY)).toEqual({
        missing: ['fda_cpr'],
        expired: [],
      });
    }
  });

  it('is clear when a renewal is approved beside the lapsed one', () => {
    const blocks = permitBlocks(
      ['nmis_meat'],
      [],
      [permit('nmis_meat', 'approved', '2026-01-01'), permit('nmis_meat', 'approved')],
      TODAY,
    );
    expect(blocks).toEqual({ missing: [], expired: [] });
  });

  it('asks nothing when the type requires nothing, and names a repeated kind once', () => {
    expect(permitBlocks([], [], [], TODAY)).toEqual({ missing: [], expired: [] });
    expect(permitBlocks(['fda_cpr', 'fda_cpr'], [], [], TODAY).missing).toEqual(['fda_cpr']);
  });

  it('words the refusal by label, missing first', () => {
    const blocks = { missing: ['fda_lto' as const], expired: ['fda_cpr' as const] };
    expect(blockingPermitKinds(blocks)).toEqual(['fda_lto', 'fda_cpr']);
    expect(permitBlocksSentence(blocks)).toBe('FDA LTO (missing), FDA CPR (expired)');
  });
});

describe('permitToday', () => {
  it('is the UTC calendar day', () => {
    expect(permitToday(new Date('2026-12-13T23:59:59Z'))).toBe('2026-12-13');
    expect(permitToday(new Date('2026-12-14T00:00:00Z'))).toBe('2026-12-14');
  });
});

describe('wire shapes', () => {
  it('files a permit with a number, a date and one to five proofs', () => {
    const proof = '3b6f3f2e-5a1c-4d8e-9f0a-1b2c3d4e5f60';
    expect(
      PermitFileSchema.safeParse({
        permitKind: 'fda_cpr',
        number: 'FR-123456',
        expiresOn: '2027-06-30',
        proofMediaIds: [proof],
      }).success,
    ).toBe(true);
    for (const proofMediaIds of [[], Array.from({ length: 6 }, () => proof)]) {
      expect(
        PermitFileSchema.safeParse({
          permitKind: 'fda_cpr',
          number: 'FR-123456',
          expiresOn: '2027-06-30',
          proofMediaIds,
        }).success,
      ).toBe(false);
    }
    expect(
      PermitFileSchema.safeParse({
        permitKind: 'fda_cpr',
        number: ' ',
        expiresOn: '30/06/2027',
        proofMediaIds: [proof],
      }).success,
    ).toBe(false);
  });

  it('needs a reason to reject and none to approve', () => {
    expect(PermitDecisionSchema.safeParse({ status: 'approved' }).success).toBe(true);
    expect(PermitDecisionSchema.safeParse({ status: 'rejected' }).success).toBe(false);
    expect(
      PermitDecisionSchema.safeParse({ status: 'rejected', note: 'The number is unreadable.' })
        .success,
    ).toBe(true);
  });

  it('gives a shopper the kind, number and issuer and no room for a proof', () => {
    const shown = { kind: 'fda_cpr', label: 'FDA CPR', number: 'FR-123456', issuer: 'FDA' };
    expect(PublicPermitSchema.safeParse(shown).success).toBe(true);
    expect(PublicPermitSchema.safeParse({ ...shown, proofMediaIds: [] }).success).toBe(false);
    expect(formatPermit(shown)).toBe('FDA CPR · FR-123456');
    expect(ProductSchema.shape.permits).toBeDefined();
  });
});
