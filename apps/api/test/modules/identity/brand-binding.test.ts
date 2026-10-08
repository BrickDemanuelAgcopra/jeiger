/**
 * The session binding's two paths that do not open a session in the request
 * that proved the password (TASK-107b · ADR-170 §2): a second factor finishes
 * the login later, so the pending login must carry the brand it began on, and
 * a registration fixes the account's home brand from the request's.
 */

import { describe, expect, it, vi } from 'vitest';

import { AuthenticationService } from '../../../src/modules/identity/authentication.service.js';
import type { User } from '../../../src/modules/identity/entities/user.entity.js';
import type { RequestContext } from '../../../src/modules/identity/identity.types.js';
import type { PendingLogin } from '../../../src/modules/identity/mfa/mfa-challenge.store.js';
import { RegistrationService } from '../../../src/modules/identity/registration.service.js';
import { FakeConfig } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';
const ACME = 'acacacac-0000-4000-8000-000000000001';

const user = {
  id: USER,
  userType: 'consumer',
  status: 'active',
  emailVerifiedAt: new Date(),
  homeBrandId: ACME,
} as User;

function authenticationWith(open: (userId: string, context: RequestContext) => Promise<unknown>) {
  return new AuthenticationService(
    {} as never,
    { findById: async () => user } as never,
    {} as never,
    { open: vi.fn(open) } as never,
    { build: async () => ({ user: {}, tokens: {} }) } as never,
    new FakeConfig() as never,
    { sendSecurityAlert: async () => undefined } as never,
    {} as never,
    { record: async () => undefined } as never,
  );
}

const pending = (brand?: string | null): PendingLogin => ({
  userId: USER,
  ip: undefined,
  userAgent: undefined,
  deviceId: undefined,
  platform: undefined,
  country: undefined,
  locale: undefined,
  ...(brand === undefined ? {} : { brand }),
  issuedAt: 0,
  expiresAt: Date.now() + 60_000,
});

describe('completing a second factor', () => {
  it('opens the session for the brand the password step was asked on', async () => {
    const seen: RequestContext[] = [];
    const authentication = authenticationWith(async (_id, context) => {
      seen.push(context);
      return {
        sessionId: 's',
        refreshToken: 'r',
        refreshTokenExpiresAt: new Date(),
        newDevice: false,
      };
    });
    await authentication.completeMfa(pending(ACME));
    await authentication.completeMfa(pending(null));
    await authentication.completeMfa(pending());
    expect(seen.map((context) => context.brand)).toEqual([ACME, null, undefined]);
    expect('brand' in (seen[2] as RequestContext)).toBe(false);
  });
});

const contextOn = (brand?: string | null): RequestContext => ({
  ip: undefined,
  userAgent: undefined,
  deviceId: undefined,
  platform: undefined,
  country: 'GB',
  locale: undefined,
  ...(brand === undefined ? {} : { brand }),
});

describe('registering', () => {
  it('fixes the account’s home brand from the request’s, and the core without one', async () => {
    const created: unknown[] = [];
    const registration = new RegistrationService(
      {
        transaction: async (work: (manager: unknown) => Promise<unknown>) =>
          work({ save: async () => undefined, create: (_e: unknown, row: unknown) => row }),
      } as never,
      { assertOpen: async () => undefined } as never,
      {
        create: async (input: unknown) => {
          created.push(input);
          return user;
        },
      } as never,
      { assertPolicy: async () => undefined, hash: async () => 'hash' } as never,
      {
        open: async () => ({
          sessionId: 's',
          refreshToken: 'r',
          refreshTokenExpiresAt: new Date(),
          newDevice: false,
        }),
      } as never,
      { build: async () => ({ user: {}, tokens: {} }) } as never,
      { send: async () => undefined } as never,
      { registered: async () => undefined } as never,
    );
    for (const brand of [ACME, null, undefined]) {
      // oxlint-disable-next-line no-await-in-loop -- in order, so `created` lines up
      await registration.register({ email: 'a@b.test', password: 'x' } as never, contextOn(brand));
    }
    expect(created.map((input) => (input as { homeBrandId: unknown }).homeBrandId)).toEqual([
      ACME,
      null,
      null,
    ]);
  });
});
