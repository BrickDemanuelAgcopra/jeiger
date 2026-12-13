/**
 * Businesses ▸ Products ▸ Permits' vocabulary (TASK-295 · `BIZ-12` D): the
 * address bar narrowed to closed lists, a decision read with the contracts'
 * own rule (a rejection needs a reason), only a permit under review drawn with
 * buttons, every status and outcome worded, and the page a sub-page of
 * Products rather than an invented §40 node.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { PERMIT_KINDS, PERMIT_STATUSES } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { NAV_NODES } from '@/lib/nav';
import {
  PERMIT_DECISION_OUTCOMES,
  PERMIT_DECISION_TEXT,
  PERMIT_NOTE_REQUIRED,
  PERMIT_STATUS_TONES,
  PERMITS_PATH,
  PRODUCTS_PATH,
  permitDecidable,
  permitDecidedOf,
  permitDecisionOf,
  permitKindLabel,
  permitKindOf,
  permitLevelOf,
  permitOffsetOf,
  permitsHref,
  permitStatusOf,
} from '@/lib/permit-consoles';

const form = (fields: Record<string, string>): FormData => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

describe('the address bar', () => {
  it('opens on the reviewing queue and reads an unknown value as no filter', () => {
    expect(permitStatusOf(undefined)).toBe('reviewing');
    expect(permitStatusOf('pending')).toBe('reviewing');
    expect(permitStatusOf('approved')).toBe('approved');
    expect(permitKindOf('fda_cpr')).toBe('fda_cpr');
    expect(permitKindOf('fda')).toBeUndefined();
    expect(permitOffsetOf('-25')).toBe(0);
    expect(permitOffsetOf('2.5')).toBe(0);
    expect(permitOffsetOf('50')).toBe(50);
    expect(permitDecidedOf('approved')).toBe('approved');
    expect(permitDecidedOf('https://elsewhere')).toBeUndefined();
    expect(permitLevelOf('product')).toBe('product');
    expect(permitLevelOf('admin')).toBeUndefined();
  });

  it('lands a decision on the same filters, on this page only', () => {
    expect(permitsHref({ status: 'reviewing', kind: 'fda_cpr', decided: 'rejected' })).toBe(
      `${PERMITS_PATH}?status=reviewing&kind=fda_cpr&decided=rejected`,
    );
    expect(permitsHref({})).toBe(PERMITS_PATH);
  });
});

describe('a decision', () => {
  it('approves with or without a note', () => {
    expect(permitDecisionOf(form({ status: 'approved' }))).toEqual({
      ok: true,
      decision: { status: 'approved' },
    });
    expect(permitDecisionOf(form({ status: 'approved', note: '  Checked with FDA.  ' }))).toEqual({
      ok: true,
      decision: { status: 'approved', note: 'Checked with FDA.' },
    });
  });

  it('refuses a rejection with no reason before any request, and an unknown status', () => {
    expect(permitDecisionOf(form({ status: 'rejected', note: '   ' }))).toEqual({
      ok: false,
      message: PERMIT_NOTE_REQUIRED,
    });
    expect(permitDecisionOf(form({ status: 'rejected', note: 'Unreadable scan.' }))).toEqual({
      ok: true,
      decision: { status: 'rejected', note: 'Unreadable scan.' },
    });
    expect(permitDecisionOf(form({ status: 'cancelled' })).ok).toBe(false);
  });

  it('draws buttons only on a permit under review', () => {
    expect(PERMIT_STATUSES.filter((status) => permitDecidable(status))).toEqual(['reviewing']);
  });
});

describe('words', () => {
  it('gives every status a tone, every kind a label and every outcome a sentence', () => {
    for (const status of PERMIT_STATUSES) expect(PERMIT_STATUS_TONES[status]).toBeDefined();
    for (const kind of PERMIT_KINDS) expect(permitKindLabel(kind)).not.toBe(kind);
    expect(permitKindLabel('fda_cpr')).toBe('FDA CPR');
    for (const outcome of PERMIT_DECISION_OUTCOMES) {
      expect(PERMIT_DECISION_TEXT[outcome].length).toBeGreaterThan(0);
    }
  });
});

describe('where the page lives', () => {
  it('is a sub-page of Products, not a §40 nav node', () => {
    expect(PERMITS_PATH.startsWith(`${PRODUCTS_PATH}/`)).toBe(true);
    expect(NAV_NODES.some((node) => node.path === PRODUCTS_PATH)).toBe(true);
    expect(NAV_NODES.some((node) => node.path.startsWith(PERMITS_PATH))).toBe(false);
  });

  it('asks the keys the admin permit routes ask', () => {
    const controller = readFileSync(
      resolve(
        import.meta.dirname,
        '../../../api/src/modules/business/products/admin-product-permits.controller.ts',
      ),
      'utf8',
    );
    expect(controller).toMatch(/@Get\(\)\s+@RequiresPermission\('permission\.business\.read'\)/u);
    expect(controller).toMatch(
      /@Patch\(':level\/:permitId'\)\s+@RequiresPermission\('permission\.business\.verify'\)/u,
    );
    const actions = readFileSync(
      resolve(import.meta.dirname, '../../src/actions/permits.actions.ts'),
      'utf8',
    );
    expect(actions).toContain("authorise(form, 'permission.business.verify')");
  });
});
