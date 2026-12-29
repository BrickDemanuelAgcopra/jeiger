/**
 * The verification form as the request the API takes (TASK-327 · `PAGE-2`).
 */

import { describe, expect, it } from 'vitest';

import { VerificationFormSchema, readVerificationForm } from '@/lib/verification-form';

const DOC = '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const TODAY = '2026-12-10';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.append('documentMediaIds', DOC);
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const LICENCE = {
  kind: 'license',
  trade: ' Electrician ',
  issuingAuthority: 'State Board',
  region: 'California',
  reference: 'C10-99213',
  expiresAt: '2027-06-01',
};

describe('a licence', () => {
  it('is sent with what it is for, its number and its last valid moment', () => {
    const read = readVerificationForm(form(LICENCE), TODAY);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(VerificationFormSchema.parse(read.input)).toEqual({
      kind: 'license',
      documentMediaIds: [DOC],
      reference: 'C10-99213',
      // The whole of its last day, so the badge does not go at midnight before it.
      expiresAt: '2027-06-01T23:59:59.000Z',
      licence: { trade: 'Electrician', issuingAuthority: 'State Board', region: 'California' },
    });
  });

  it('is not sent until every box is filled, each named under itself', () => {
    const read = readVerificationForm(form({ kind: 'license', trade: 'Electrician' }), TODAY);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.fieldErrors.map((error) => error.path).toSorted()).toEqual([
      'expiresAt',
      'issuingAuthority',
      'reference',
      'region',
    ]);
  });

  it('is not sent already expired', () => {
    const read = readVerificationForm(form({ ...LICENCE, expiresAt: '2026-12-01' }), TODAY);
    expect(read.ok ? [] : read.fieldErrors).toEqual([
      expect.objectContaining({ path: 'expiresAt', code: 'expired' }),
    ]);
  });
});

describe('a business registration', () => {
  it('needs none of the licence boxes and sends none, whatever was left in them', () => {
    const read = readVerificationForm(
      form({ kind: 'business', trade: 'left over', region: 'left over' }),
      TODAY,
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(VerificationFormSchema.parse(read.input)).toEqual({
      kind: 'business',
      documentMediaIds: [DOC],
      reference: null,
      expiresAt: null,
      licence: null,
    });
  });
});
