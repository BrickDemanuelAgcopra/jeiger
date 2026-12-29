/**
 * A licence as fields (TASK-327 · `PAGE-2`, `VER-2`): what the API refuses,
 * what a form asks for, and the day a warning goes out.
 */

import { describe, expect, it } from 'vitest';

import {
  LicenceDetailsSchema,
  PublicLicenceReadSchema,
  VerificationSubmitSchema,
  licenceFormProblems,
  licenceNoticeDay,
  licenceSubmitProblems,
} from '../src/business.js';
import { configKey } from '../src/config-keys.js';
import { notificationTemplate } from '../src/notification-templates.js';

const LICENCE = { trade: 'Electrician', issuingAuthority: 'State Board', region: 'California' };
const FORM = { ...LICENCE, reference: 'C10-99213', expiresOn: '2027-06-01' };
const TODAY = '2026-12-10';

const paths = (problems: readonly { path: string; code: string }[]): string[] =>
  problems.map((problem) => `${problem.path}:${problem.code}`).toSorted();

describe('what the API refuses about licence fields', () => {
  it('takes them on a licence, with or without, and refuses them on anything else', () => {
    expect(licenceSubmitProblems({ kind: 'license', licence: LICENCE })).toEqual([]);
    expect(licenceSubmitProblems({ kind: 'license' })).toEqual([]);
    expect(licenceSubmitProblems({ kind: 'business' })).toEqual([]);
    expect(paths(licenceSubmitProblems({ kind: 'business', licence: LICENCE }))).toEqual([
      'licence:not_a_licence',
    ]);
    expect(paths(licenceSubmitProblems({ kind: 'organizer', licence: LICENCE }))).toEqual([
      'licence:not_a_licence',
    ]);
  });

  it('keeps the fields optional on the wire, trimmed and bounded when sent', () => {
    const base = { kind: 'license', documentMediaIds: ['11111111-1111-4111-8111-111111111111'] };
    expect(VerificationSubmitSchema.safeParse(base).success).toBe(true);
    expect(
      VerificationSubmitSchema.parse({ ...base, licence: { ...LICENCE, trade: '  Plumber ' } })
        .licence?.trade,
    ).toBe('Plumber');
    expect(LicenceDetailsSchema.safeParse({ ...LICENCE, region: '   ' }).success).toBe(false);
    expect(LicenceDetailsSchema.safeParse({ ...LICENCE, trade: 'x'.repeat(121) }).success).toBe(
      false,
    );
    expect(LicenceDetailsSchema.safeParse({ ...LICENCE, number: '1' }).success).toBe(false);
  });
});

describe('what a licence form asks for', () => {
  it('accepts a licence that states all five and has not expired', () => {
    expect(licenceFormProblems(FORM, TODAY)).toEqual([]);
  });

  it('names every box left empty', () => {
    expect(
      paths(
        licenceFormProblems(
          { trade: ' ', issuingAuthority: '', region: '', reference: '  ', expiresOn: '' },
          TODAY,
        ),
      ),
    ).toEqual([
      'expiresAt:required',
      'issuingAuthority:required',
      'reference:required',
      'region:required',
      'trade:required',
    ]);
  });

  it('refuses a licence that has run out, today included, and a day it cannot read', () => {
    expect(paths(licenceFormProblems({ ...FORM, expiresOn: '2026-12-09' }, TODAY))).toEqual([
      'expiresAt:expired',
    ]);
    expect(paths(licenceFormProblems({ ...FORM, expiresOn: TODAY }, TODAY))).toEqual([
      'expiresAt:expired',
    ]);
    expect(licenceFormProblems({ ...FORM, expiresOn: '2026-12-11' }, TODAY)).toEqual([]);
    expect(paths(licenceFormProblems({ ...FORM, expiresOn: '11/12/2027' }, TODAY))).toEqual([
      'expiresAt:required',
    ]);
  });
});

describe('the warning before a licence runs out', () => {
  it('is the configured number of days ahead, as a UTC day', () => {
    expect(licenceNoticeDay('2026-12-10', 30)).toBe('2027-01-09');
    expect(licenceNoticeDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(licenceNoticeDay('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('is not sent for zero, a negative or a fraction', () => {
    expect(licenceNoticeDay('2026-12-10', 0)).toBeNull();
    expect(licenceNoticeDay('2026-12-10', -3)).toBeNull();
    expect(licenceNoticeDay('2026-12-10', 1.5)).toBeNull();
  });

  it('ships a working default, a paywall that is off, and two notices nobody has written yet', () => {
    expect(configKey('verification.license_expiry_notice_days')?.default).toBe(30);
    // Off: turned on with no plan granting `licenses`, it would close the badge to everybody.
    expect(configKey('verification.license_requires_plan')?.default).toBe(false);
    for (const key of ['business.license_expiring', 'business.license_expired'] as const) {
      expect(notificationTemplate(key)).toMatchObject({ category: 'business', placeholder: true });
    }
  });
});

describe('what a reader is shown', () => {
  it('is one strict shape, or nothing', () => {
    expect(PublicLicenceReadSchema.safeParse({ licence: null }).success).toBe(true);
    const shown = {
      ...LICENCE,
      number: 'C10-99213',
      expiresAt: '2027-06-01T00:00:00.000Z',
      verifiedAt: '2026-06-01T00:00:00.000Z',
    };
    expect(PublicLicenceReadSchema.safeParse({ licence: shown }).success).toBe(true);
    // Nothing about who filed it or which documents were read.
    expect(
      PublicLicenceReadSchema.safeParse({ licence: { ...shown, submittedBy: 'x' } }).success,
    ).toBe(false);
  });
});
