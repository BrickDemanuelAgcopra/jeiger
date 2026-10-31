/**
 * TASK-222 (`CS-8`; PRD §12 q1341 B, q1342): Send of a venueless Meetup whose
 * guests share the cost waits for the organizer's payout account. Every case
 * that must not ask — a Date Event, a venue, an organizer covering all, the
 * switch off or absent — answers no error and, where it matters, asks nothing.
 */

import { describe, expect, it } from 'vitest';

import { organizerPayoutErrors } from '../../../src/modules/costshare/negotiation/negotiation.service.js';

const ORGANIZER = '0c0c0c0c-2222-4222-8222-222222222201';
const VENUE = '0c0c0c0c-2222-4222-8222-222222222202';

function ports(flagOn: boolean, payable: boolean) {
  const asked: string[] = [];
  return {
    asked,
    flags: {
      isOn: async (key: string) => {
        asked.push(`flag:${key}`);
        return flagOn;
      },
    },
    payouts: {
      payableAccount: async (ownerType: string, ownerId: string) => {
        asked.push(`payout:${ownerType}:${ownerId}`);
        return payable
          ? {
              ownerType: 'user' as const,
              ownerId,
              stripeAccountId: 'acct_1',
              country: 'GB',
              defaultCurrency: 'gbp',
            }
          : null;
      },
    },
  };
}

const meetup = { type: 'meetup', venueBusinessId: null, organizerUserId: ORGANIZER } as const;

describe('organizerPayoutErrors', () => {
  it('refuses Send until the organizer of a venueless Meetup can be paid', async () => {
    const { flags, payouts, asked } = ports(true, false);

    expect(await organizerPayoutErrors(meetup, 'EQUAL', flags, payouts)).toEqual([
      expect.objectContaining({ field: 'payout', code: 'payout_account_required' }),
    ]);
    expect(asked).toEqual(['flag:meetup_organizer_payee', `payout:user:${ORGANIZER}`]);
  });

  it('lets Send through once the organizer can be paid', async () => {
    const { flags, payouts } = ports(true, true);
    expect(await organizerPayoutErrors(meetup, 'CUSTOM', flags, payouts)).toEqual([]);
  });

  it('asks nothing for a Date Event, a venue, an organizer covering all or no organizer', async () => {
    const { flags, payouts, asked } = ports(true, false);
    for (const [event, scheme] of [
      [{ ...meetup, type: 'date' }, 'FIFTY_FIFTY'],
      [{ ...meetup, venueBusinessId: VENUE }, 'EQUAL'],
      [meetup, 'ORGANIZER_ALL'],
      [{ ...meetup, organizerUserId: null }, 'EQUAL'],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- four independent cases, in order.
      expect(await organizerPayoutErrors(event, scheme, flags, payouts)).toEqual([]);
    }
    expect(asked).toEqual([]);
  });

  it('asks nothing more while the switch is off, or with no switch or account port', async () => {
    const off = ports(false, false);
    expect(await organizerPayoutErrors(meetup, 'EQUAL', off.flags, off.payouts)).toEqual([]);
    expect(off.asked).toEqual(['flag:meetup_organizer_payee']);

    const on = ports(true, false);
    expect(await organizerPayoutErrors(meetup, 'EQUAL', undefined, on.payouts)).toEqual([]);
    expect(await organizerPayoutErrors(meetup, 'EQUAL', on.flags, undefined)).toEqual([]);
    expect(on.asked).toEqual([]);
  });
});
