/**
 * TASK-193 · `HOME-5` · PRD §12 q1302, q1304 — `GiftPayabilityService`.
 *
 * `null` while `gift_payable_shops` is off, with no Connect read at all: that
 * is "unknown", and q1304's rule is that unknown draws Gift this exactly as
 * before. On, the asked businesses that can be paid, once each, sorted.
 */

import { describe, expect, it } from 'vitest';

import { GiftPayabilityService } from '../../../../src/modules/commerce/gifts/gift-payability.service.js';

const A = '0a000000-0000-4000-8000-00000000000a';
const B = '0b000000-0000-4000-8000-00000000000b';
const C = '0c000000-0000-4000-8000-00000000000c';

function service(on: boolean, payable: readonly string[]) {
  const flagsAsked: string[] = [];
  const reads: { ownerType: string; ids: string[] }[] = [];
  const subject = new GiftPayabilityService(
    {
      isOn: async (key: string) => {
        flagsAsked.push(key);
        return on;
      },
    } as never,
    {
      payableOwners: async (ownerType: string, ids: readonly string[]) => {
        reads.push({ ownerType, ids: [...ids] });
        return new Set(ids.filter((id) => payable.includes(id)));
      },
    } as never,
  );
  return { subject, flagsAsked, reads };
}

describe('GiftPayabilityService (TASK-193)', () => {
  it('answers null, and reads nothing, while gift_payable_shops is off', async () => {
    const { subject, flagsAsked, reads } = service(false, [A]);

    expect(await subject.payableBusinesses([A, B], {})).toBeNull();
    expect(flagsAsked).toEqual(['gift_payable_shops']);
    expect(reads).toEqual([]);
  });

  it('answers the payable businesses, sorted, asked once each, as businesses', async () => {
    const { subject, reads } = service(true, [C, A]);

    expect(await subject.payableBusinesses([C, B, A, C], {})).toEqual([A, C]);
    expect(reads).toEqual([{ ownerType: 'business', ids: [C, B, A] }]);
  });

  it('answers an empty list when none can be paid: known, and nobody', async () => {
    const { subject } = service(true, []);

    expect(await subject.payableBusinesses([A], {})).toEqual([]);
  });
});
