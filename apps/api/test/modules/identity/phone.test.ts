/**
 * Registering and verifying by phone (`AUTH-1` phone path, `AUTH-2`), and the
 * two controllers that expose it.
 *
 * The OTP mechanics are `otp.test.ts`'s. What is here is the *account* half:
 * that availability is checked before an SMS is paid for, that a code issued
 * for one purpose cannot be spent on the other, and that a challenge belonging
 * to one account cannot attach a number to another.
 */

import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { PhoneController } from '../../../src/modules/identity/phone.controller.js';
import { PhoneService } from '../../../src/modules/identity/phone.service.js';
import { RegistrationAvailability } from '../../../src/modules/identity/registration-availability.service.js';
import type { RequestContext } from '../../../src/modules/identity/identity.types.js';
import { FakeConfig } from './support/fakes.js';

const PHONE = '+1 (415) 555-0123';
const NORMALISED = '+14155550123';
const USER = '11111111-2222-4333-8444-555555555555';
const OTHER = '22222222-2222-4333-8444-555555555555';
const PASSWORD = 'correct horse battery staple';

const context = (overrides: Partial<RequestContext> = {}): RequestContext => ({
  ip: '203.0.113.7',
  userAgent: 'Mozilla/5.0 (Test)',
  deviceId: 'install-1',
  platform: 'web',
  country: 'US',
  locale: 'en',
  ...overrides,
});

/** Any collaborator that should not be reached. */
const unreachable = (): never => {
  throw new Error('the guard let a refused request through');
};

interface VerifiedShape {
  purpose: 'register' | 'verify_phone';
  phone: string;
  userId?: string;
  country?: string;
  locale?: string;
}

function build(
  options: {
    config?: FakeConfig;
    existingPhoneOwner?: string | null;
    verified?: VerifiedShape;
  } = {},
) {
  const config = options.config ?? new FakeConfig();

  const start = vi.fn(async (input: { phone: string; purpose: string }) => ({
    challengeId: 'challenge-1',
    expiresAt: new Date().toISOString(),
    attemptsRemaining: 5,
    resendsRemaining: 3,
    resendAvailableInSeconds: 60,
    channel: 'sms' as const,
    voiceAvailable: true,
    // Echoed back so the assertions can see what the service asked for.
    __input: input,
  }));
  const verify = vi.fn(
    async () => options.verified ?? ({ purpose: 'register', phone: NORMALISED } as VerifiedShape),
  );

  const setVerifiedPhone = vi.fn(async () => undefined);
  const created: unknown[] = [];
  const users = {
    findByPhone: async () =>
      options.existingPhoneOwner === undefined || options.existingPhoneOwner === null
        ? null
        : { id: options.existingPhoneOwner },
    findById: async (id: string) => ({ id, emailVerifiedAt: null, phoneVerifiedAt: new Date() }),
    setVerifiedPhone,
    create: async (input: unknown) => {
      created.push(input);
      return { id: 'new-user' };
    },
    toAuthenticatedUser: (row: { id: string }) => ({ id: row.id, phoneVerified: true }),
  };

  const service = new PhoneService(
    {
      transaction: async (work: (m: unknown) => unknown) =>
        work({ create: () => ({}), save: async () => ({}) }),
    } as never,
    new RegistrationAvailability(config as never),
    users as never,
    { start, verify } as never,
    { assertPolicy: async () => undefined, hash: async () => '$argon2id$x' } as never,
    { open: async () => ({ sessionId: 's1', newDevice: false }) } as never,
    { build: async (user: { id: string }) => ({ user, tokens: {} }) } as never,
    { registered: async () => undefined } as never,
  );

  return { service, start, verify, setVerifiedPhone, created, config };
}

describe('starting a phone registration', () => {
  it('checks the country and platform rules before an SMS is paid for', async () => {
    // The gate is the reason `RegistrationAvailability` was extracted: a rule
    // only the email path consulted would be a rule with a bypass.
    const config = new FakeConfig({ 'auth.registration_enabled': false } as never);
    const { service, start } = build({ config });

    await expect(
      service.startRegistration({ phone: PHONE, ipHash: null }, context()),
    ).rejects.toMatchObject({ name: 'RegistrationClosedError', reason: 'disabled' });
    expect(start).not.toHaveBeenCalled();
  });

  it('refuses a number that already has an account, before spending one', async () => {
    const { service, start } = build({ existingPhoneOwner: USER });

    await expect(
      service.startRegistration({ phone: PHONE, ipHash: null }, context()),
    ).rejects.toMatchObject({ name: 'PhoneAlreadyRegisteredError' });
    expect(start).not.toHaveBeenCalled();
  });

  it('normalises the number before anything else sees it', async () => {
    // One number is one row: `+1 (415) 555-0123` and `+14155550123` must index
    // identically, or the second attempt creates a second account.
    const { service, start } = build();
    await service.startRegistration({ phone: PHONE, ipHash: 'a'.repeat(64) }, context());

    expect(start.mock.calls[0]?.[0]).toMatchObject({
      phone: NORMALISED,
      purpose: 'register',
      ipHash: 'a'.repeat(64),
      country: 'US',
      locale: 'en',
    });
  });
});

describe('starting a phone verification', () => {
  it('does not apply the registration gate — the account already exists', async () => {
    // A country that stopped accepting new accounts should not strip its
    // existing users of Date Mode.
    const config = new FakeConfig({ 'auth.registration_enabled': false } as never);
    const { service, start } = build({ config });

    await expect(service.startVerification(USER, PHONE, context(), null)).resolves.toMatchObject({
      channel: 'sms',
    });
    expect(start.mock.calls[0]?.[0]).toMatchObject({ purpose: 'verify_phone', userId: USER });
  });

  it('allows re-verifying a number this account already holds', async () => {
    const { service } = build({ existingPhoneOwner: USER });
    await expect(service.startVerification(USER, PHONE, context(), null)).resolves.toMatchObject({
      channel: 'sms',
    });
  });

  it('refuses a number that belongs to somebody else', async () => {
    const { service } = build({ existingPhoneOwner: OTHER });
    await expect(service.startVerification(USER, PHONE, context(), null)).rejects.toMatchObject({
      name: 'PhoneAlreadyRegisteredError',
    });
  });
});

describe('the purpose is what a code is allowed to buy', () => {
  it('will not let a verification code create an account', async () => {
    const { service, created } = build({
      verified: { purpose: 'verify_phone', phone: NORMALISED, userId: USER },
    });

    await expect(
      service.registerWithPhone(
        { challengeId: 'c', code: '123456', password: PASSWORD },
        context(),
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });
    expect(created).toEqual([]);
  });

  it('will not let a registration code attach a number to an account', async () => {
    const { service, setVerifiedPhone } = build({
      verified: { purpose: 'register', phone: NORMALISED },
    });

    await expect(service.confirmPhone(USER, 'c', '123456')).rejects.toMatchObject({
      reason: 'invalid',
    });
    expect(setVerifiedPhone).not.toHaveBeenCalled();
  });

  it('will not let one account spend another’s challenge', async () => {
    const { service, setVerifiedPhone } = build({
      verified: { purpose: 'verify_phone', phone: NORMALISED, userId: OTHER },
    });

    await expect(service.confirmPhone(USER, 'c', '123456')).rejects.toMatchObject({
      reason: 'invalid',
    });
    expect(setVerifiedPhone).not.toHaveBeenCalled();
  });
});

describe('completing a phone registration', () => {
  it('creates a consumer account, already verified, with no address', async () => {
    const { service, created } = build();

    const session = await service.registerWithPhone(
      { challengeId: 'c', code: '123456', password: PASSWORD, displayName: 'Ada' },
      context(),
    );

    expect(session.user).toMatchObject({ id: 'new-user' });
    expect(created).toEqual([
      {
        phone: NORMALISED,
        // The OTP is the proof; unlike the email path, nothing is sent to wait for.
        phoneVerified: true,
        displayName: 'Ada',
        country: 'US',
        locale: 'en',
        userType: 'consumer',
        homeBrandId: null,
      },
    ]);
  });

  it('re-checks availability after the code, because a config row can change', async () => {
    const config = new FakeConfig();
    const { service } = build({ config });
    config.set('auth.registration_enabled', false);

    await expect(
      service.registerWithPhone(
        { challengeId: 'c', code: '123456', password: PASSWORD },
        context(),
      ),
    ).rejects.toMatchObject({ name: 'RegistrationClosedError' });
  });

  it('writes the number and its verification together', async () => {
    const { service, setVerifiedPhone } = build({
      verified: { purpose: 'verify_phone', phone: NORMALISED, userId: USER },
    });

    const user = await service.confirmPhone(USER, 'c', '123456');
    expect(setVerifiedPhone).toHaveBeenCalledWith(USER, NORMALISED);
    expect(user).toMatchObject({ phoneVerified: true });
  });
});

describe('PhoneController', () => {
  const httpRequest = { ip: '203.0.113.7', headers: { 'user-agent': 'Test' } } as never;
  const fingerprint = { hashIp: () => 'a'.repeat(64) } as never;

  const controller = (phones: unknown, otp: unknown = { resend: unreachable }) =>
    new PhoneController(phones as never, otp as never, fingerprint);

  it('maps a closed registration to a 403 rather than a 500', async () => {
    const { service } = build({
      config: new FakeConfig({ 'auth.registration_enabled': false } as never),
    });

    await expect(controller(service).start(httpRequest, { phone: PHONE })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('maps a taken number to a 409', async () => {
    const { service } = build({ existingPhoneOwner: USER });
    await expect(controller(service).start(httpRequest, { phone: PHONE })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('maps a wrong code to a 400 that names the reason', async () => {
    const { service } = build({ verified: { purpose: 'register', phone: NORMALISED } });
    const refusal = await controller(service)
      .verifyPhone(USER, { challengeId: 'c', code: '123456' })
      .catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(BadRequestException);
    expect((refusal as BadRequestException).getResponse()).toMatchObject({ reason: 'invalid' });
  });

  it('defaults a resend to SMS, so voice is never automatic', async () => {
    const resend = vi.fn(async (_id: string, _channel: string, _ipHash: string | null) => ({
      channel: 'sms',
    }));
    await controller({}, { resend }).resend(httpRequest, { challengeId: 'c' } as never);
    expect(resend).toHaveBeenCalledWith('c', 'sms', 'a'.repeat(64));

    await controller({}, { resend }).resend(httpRequest, {
      challengeId: 'c',
      channel: 'voice',
    } as never);
    expect(resend).toHaveBeenLastCalledWith('c', 'voice', 'a'.repeat(64));
  });

  it('passes the hashed IP down, never the address itself', async () => {
    const { service, start } = build();
    await controller(service).start(httpRequest, { phone: PHONE });
    expect(start.mock.calls[0]?.[0]).toMatchObject({ ipHash: 'a'.repeat(64) });
    expect(JSON.stringify(start.mock.calls[0]?.[0])).not.toContain('203.0.113.7');
  });

  it('scopes a verification start to the caller’s own account', async () => {
    const { service, start } = build();
    await controller(service).startVerification(httpRequest, USER, { phone: PHONE });
    expect(start.mock.calls[0]?.[0]).toMatchObject({ userId: USER, purpose: 'verify_phone' });
  });

  it('registers by phone through the same context the email path builds', async () => {
    const { service, created } = build();
    await controller(service).registerByPhone(httpRequest, {
      challengeId: 'c',
      code: '123456',
      password: PASSWORD,
      country: 'CA',
      locale: 'fr-CA',
      device: { platform: 'ios' },
    });

    expect(created[0]).toMatchObject({ country: 'CA', locale: 'fr-CA', userType: 'consumer' });
  });
});
