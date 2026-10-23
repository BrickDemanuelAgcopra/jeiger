/**
 * `GET /me/country-hints` (TASK-133 · `EVT-6`, PRD §12 q1236).
 *
 * What the web's phone box defaults its country from when the edge sends no
 * visitor country. Asserted: whose account it reads (the principal's, never an
 * id from the request), that a phone becomes its country and **never leaves
 * as a number**, and that anything that is not a real country answers `null`.
 */

import { UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { User } from '../../../src/modules/identity/entities/user.entity.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import {
  MeCountryHintsController,
  phoneCountryOf,
} from '../../../src/modules/identity/me-country-hints.controller.js';
import type { UserStore } from '../../../src/modules/identity/user-store.service.js';

const USER = '11111111-2222-4333-8444-555555555555';

const principal: Principal = {
  id: USER,
  userType: 'consumer',
  status: 'active',
  emailVerified: true,
  phoneVerified: true,
  sessionId: '99999999-2222-4333-8444-555555555555',
  roles: [],
  impersonatedBy: null,
};

function controller(user: Partial<User> | null, phone: string | null) {
  const findById = vi.fn(async () => (user === null ? null : ({ id: USER, ...user } as User)));
  const phoneOf = vi.fn(() => phone);
  const users = { findById, phoneOf } as unknown as UserStore;
  return { hints: new MeCountryHintsController(users), findById, phoneOf };
}

describe('phoneCountryOf', () => {
  it.each([
    ['+639171234567', 'PH'],
    ['+14155550123', 'US'],
    ['+4915112345678', 'DE'],
  ])('reads %s as %s', (phone, country) => {
    expect(phoneCountryOf(phone)).toBe(country);
  });

  it.each([
    ['no number', null],
    ['a non-geographic number', '+80012345678'],
    ['a number the metadata does not hold as valid', '+447700900123'],
    ['not a number', 'call me'],
  ])('answers null for %s', (_why, phone) => {
    expect(phoneCountryOf(phone)).toBeNull();
  });
});

describe('MeCountryHintsController', () => {
  it("answers the caller's own country and their phone's country, never the number", async () => {
    const { hints, findById } = controller({ country: 'US' }, '+639171234567');

    const answer = await hints.hints(principal);

    expect(findById).toHaveBeenCalledWith(USER);
    expect(answer).toEqual({ country: 'US', phoneCountry: 'PH' });
    expect(JSON.stringify(answer)).not.toContain('917');
  });

  it('answers null for an account with no country and no phone', async () => {
    const { hints } = controller({ country: null }, null);
    expect(await hints.hints(principal)).toEqual({ country: null, phoneCountry: null });
  });

  it('answers null for a stored country that is not an alpha-2 code', async () => {
    const { hints } = controller({ country: 'usa' }, null);
    expect((await hints.hints(principal)).country).toBeNull();
  });

  it('is a 401 once the account is gone', async () => {
    const { hints } = controller(null, null);
    await expect(hints.hints(principal)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
