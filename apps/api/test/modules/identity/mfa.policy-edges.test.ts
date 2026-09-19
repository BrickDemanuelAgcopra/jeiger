/**
 * The second-factor rules at their edges (`AUTH-4`, `CFG-2`).
 *
 * `mfa.test.ts` walks the ordinary paths. This file pins the cases a release
 * could break without anybody noticing from the happy path:
 *
 *  - an internal-role holder is held to `security.mfa_required_for_internal_roles`
 *    even on a consumer account, and an unreachable role store drops the
 *    account back to its ordinary policy rather than locking an operator out;
 *  - every config read is scoped to the account's region when it has one;
 *  - a passkey failure is translated into the refusal a client can act on
 *    (`expired` vs `invalid`), and anything that is not a verification failure
 *    propagates rather than being counted as a wrong answer;
 *  - the authenticator-app label falls back from address to number to id.
 */

import { describe, expect, it, vi } from 'vitest';

import { MfaService } from '../../../src/modules/identity/mfa/mfa.service.js';
import { PasskeyVerificationError } from '../../../src/modules/identity/mfa/passkey.service.js';
import type { User } from '../../../src/modules/identity/entities/user.entity.js';
import { MfaRejectedError } from '../../../src/modules/identity/identity.types.js';
import { FakeConfig } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';
const TOKEN = 'mfa-token';

const account = (overrides: Partial<User> = {}): User =>
  ({ id: USER, userType: 'consumer', country: null, displayName: null, ...overrides }) as User;

interface Options {
  readonly totpEnabled?: boolean;
  readonly passkeys?: number;
  readonly recoveryCodes?: number;
  readonly config?: FakeConfig;
  readonly rolesOf?: () => Promise<readonly string[]>;
  readonly register?: () => Promise<{ id: string }>;
  readonly verifyAssertion?: () => Promise<unknown>;
  readonly email?: string | null;
  readonly phone?: string | null;
  readonly pendingCountry?: string;
  readonly hasPassword?: boolean;
}

const build = (options: Options = {}) => {
  const state = {
    totpEnabled: options.totpEnabled ?? false,
    passkeys: options.passkeys ?? 0,
    recoveryCodes: options.recoveryCodes ?? 0,
  };
  const configReads: { key: string; scope: unknown }[] = [];
  const baseConfig = options.config ?? new FakeConfig();
  const config = {
    get: async (key: string, scope?: unknown) => {
      configReads.push({ key, scope });
      return baseConfig.get(key as never);
    },
  };

  const totp = {
    isEnabled: vi.fn(async () => state.totpEnabled),
    begin: vi.fn(async (_id: string, label: string) => ({ label })),
    confirm: vi.fn(async (_id: string, code: string) => code === '123456'),
    verify: vi.fn(async () => false),
    remove: vi.fn(async () => true),
  };
  const passkeys = {
    countFor: vi.fn(async () => state.passkeys),
    listFor: vi.fn(async () =>
      Array.from({ length: state.passkeys }, (_value, index) => ({
        id: `passkey-${String(index)}`,
        label: 'This device',
        deviceType: 'single_device',
        backedUp: false,
        attachment: 'platform',
        transports: [],
        createdAt: new Date(),
        lastUsedAt: null,
      })),
    ),
    registrationOptions: vi.fn(async () => ({
      challengeId: 'c',
      expiresAt: new Date(),
      options: {},
    })),
    authenticationOptions: vi.fn(async () => ({
      challengeId: 'c',
      expiresAt: new Date(),
      options: {},
    })),
    register: vi.fn(options.register ?? (async () => ({ id: 'passkey-new' }))),
    verifyAssertion: vi.fn(options.verifyAssertion ?? (async () => ({ userId: USER }))),
    remove: vi.fn(async () => {
      state.passkeys -= 1;
      return true;
    }),
  };
  const recoveryCodes = {
    remaining: vi.fn(async () => state.recoveryCodes),
    regenerate: vi.fn(async () => ['CODE0', 'CODE1']),
    consume: vi.fn(async () => false),
    clear: vi.fn(async () => {
      state.recoveryCodes = 0;
    }),
  };
  const challenges = {
    readPendingLogin: vi.fn(async (token: string) =>
      token === TOKEN
        ? {
            userId: USER,
            ip: '203.0.113.7',
            userAgent: 'vitest',
            ...(options.pendingCountry === undefined ? {} : { country: options.pendingCountry }),
          }
        : null,
    ),
    closePendingLogin: vi.fn(async () => {}),
    countFailure: vi.fn(async () => 3),
  };
  const activity = { record: vi.fn(async () => {}) };

  const service = new MfaService(
    {
      findOne: async () => ((options.hasPassword ?? true) ? { userId: USER } : null),
    } as never,
    totp as never,
    passkeys as never,
    recoveryCodes as never,
    challenges as never,
    { listFor: async () => [] } as never,
    {
      emailOf: () => (options.email === undefined ? 'someone@example.com' : options.email),
      phoneOf: () => options.phone ?? null,
    } as never,
    config as never,
    { rolesOf: options.rolesOf ?? (async () => []) } as never,
    activity as never,
  );

  return { service, state, totp, passkeys, recoveryCodes, challenges, activity, configReads };
};

async function refusal(promise: Promise<unknown>): Promise<MfaRejectedError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(MfaRejectedError);
  return error as MfaRejectedError;
}

describe('the policy for internal roles', () => {
  it('requires a factor of an operator whose login is a consumer account', async () => {
    const { service } = build({ rolesOf: async () => ['super_admin'] });
    expect(await service.policyFor(account())).toBe('required');
  });

  it('falls back to the ordinary rule when the internal-role requirement is switched off', async () => {
    const { service } = build({
      rolesOf: async () => ['super_admin'],
      config: new FakeConfig({ 'security.mfa_required_for_internal_roles': false }),
    });
    expect(await service.policyFor(account())).toBe('optional');
  });

  it('drops an account to its ordinary policy when the role store cannot answer', async () => {
    const { service } = build({
      rolesOf: async () => {
        throw new Error('rbac down');
      },
    });
    expect(await service.policyFor(account())).toBe('optional');

    const { service: odd } = build({
      rolesOf: () => Promise.reject(new Error('unreachable')),
      config: new FakeConfig({ 'auth.business_2fa': 'required' }),
    });
    expect(await odd.policyFor(account({ userType: 'business' }))).toBe('required');
  });

  it('survives a rejection that is not an Error at all', async () => {
    const { service } = build({
      // A driver that rejects with a string must not crash the policy decision.
      rolesOf: () => Promise.reject('not an error'),
    });
    expect(await service.policyFor(account())).toBe('optional');
  });

  it('asks the business rule for the account’s own region', async () => {
    const { service, configReads } = build();
    await service.policyFor(account({ userType: 'business', country: 'DE' }));

    expect(configReads).toContainEqual({ key: 'auth.business_2fa', scope: { region: 'DE' } });
  });

  it('asks whether passkeys are enabled in the account’s region, or globally without one', async () => {
    const { service, configReads } = build();
    await service.passkeysEnabled('FR');
    await service.passkeysEnabled(null);

    expect(configReads).toEqual([
      { key: 'auth.passkeys_enabled', scope: { region: 'FR' } },
      { key: 'auth.passkeys_enabled', scope: {} },
    ]);
  });
});

describe('passkeys at the step-up', () => {
  it('asks for options in the pending login’s country, or none', async () => {
    const withCountry = build({ pendingCountry: 'GB' });
    await withCountry.service.passkeyOptionsForChallenge(TOKEN);
    expect(withCountry.passkeys.authenticationOptions).toHaveBeenCalledWith(USER, 'GB');

    const without = build();
    await without.service.passkeyOptionsForChallenge(TOKEN);
    expect(without.passkeys.authenticationOptions).toHaveBeenCalledWith(USER, null);
  });

  it('refuses options for a token that is not a pending login', async () => {
    const { service } = build();
    expect((await refusal(service.passkeyOptionsForChallenge('stale'))).reason).toBe(
      'challenge_unknown',
    );
  });

  it('closes the pending login on a verified assertion', async () => {
    const { service, challenges } = build({ pendingCountry: 'GB' });
    expect(await service.verifyPasskey(TOKEN, 'c', {} as never)).toMatchObject({ userId: USER });
    expect(challenges.closePendingLogin).toHaveBeenCalledWith(TOKEN);
  });

  it('propagates an infrastructure failure instead of charging an attempt for it', async () => {
    const { service, challenges, activity } = build({
      verifyAssertion: async () => {
        throw new Error('redis unavailable');
      },
    });

    await expect(service.verifyPasskey(TOKEN, 'c', {} as never)).rejects.toThrow(
      'redis unavailable',
    );
    expect(challenges.countFailure).not.toHaveBeenCalled();
    expect(activity.record).not.toHaveBeenCalled();
  });
});

describe('enrolment edges', () => {
  it('refuses a TOTP confirmation with the wrong code', async () => {
    const { service, recoveryCodes } = build();
    expect((await refusal(service.confirmTotp(account(), '000000'))).reason).toBe('invalid');
    expect(recoveryCodes.regenerate).not.toHaveBeenCalled();
  });

  it('keeps an existing set when TOTP joins a passkey that already brought codes', async () => {
    const { service, recoveryCodes } = build({ passkeys: 1, recoveryCodes: 8 });
    expect(await service.confirmTotp(account(), '123456')).toEqual({ recoveryCodes: null });
    expect(recoveryCodes.regenerate).not.toHaveBeenCalled();
  });

  it('issues a fresh set when the passkey’s codes have all been spent', async () => {
    const { service } = build({ passkeys: 1, recoveryCodes: 0 });
    expect(await service.confirmTotp(account(), '123456')).toEqual({
      recoveryCodes: ['CODE0', 'CODE1'],
    });
  });

  it('refuses to remove an authenticator the account does not have', async () => {
    const { service, totp } = build();
    expect((await refusal(service.removeTotp(account(), '123456'))).reason).toBe('not_enrolled');
    expect(totp.verify).not.toHaveBeenCalled();
  });

  it('names the passkey after the display name, or the sign-in identifier without one', async () => {
    const named = build();
    await named.service.passkeyRegistrationOptions(account({ displayName: 'Ada', country: 'GB' }));
    expect(named.passkeys.registrationOptions).toHaveBeenCalledWith(
      USER,
      'someone@example.com',
      'Ada',
      'GB',
    );

    const anonymous = build({ email: null, phone: '+447700900123' });
    await anonymous.service.passkeyRegistrationOptions(account());
    expect(anonymous.passkeys.registrationOptions).toHaveBeenCalledWith(
      USER,
      '+447700900123',
      '+447700900123',
      null,
    );
  });

  it('labels the authenticator with the account id when it has neither address nor number', async () => {
    const { service, totp } = build({ email: null, phone: null });
    await service.beginTotp(account());
    expect(totp.begin).toHaveBeenCalledWith(USER, USER, expect.any(String));
  });

  it('tells an expired passkey request apart from one that failed verification', async () => {
    const expired = build({
      register: async () => {
        throw new PasskeyVerificationError('challenge');
      },
    });
    const late = await refusal(expired.service.registerPasskey(account(), 'c', {} as never, 'k'));
    expect(late.reason).toBe('expired');
    expect(late.message).toMatch(/expired/u);

    const forged = build({
      register: async () => {
        throw new PasskeyVerificationError('verification');
      },
    });
    const bad = await refusal(forged.service.registerPasskey(account(), 'c', {} as never, 'k'));
    expect(bad.reason).toBe('invalid');
  });

  it('lets an unexpected registration failure propagate unchanged', async () => {
    const { service } = build({
      register: async () => {
        throw new TypeError('db gone');
      },
    });
    await expect(service.registerPasskey(account(), 'c', {} as never, undefined)).rejects.toThrow(
      TypeError,
    );
  });

  it('hands codes over with a first passkey and not with a later one', async () => {
    const first = build();
    expect(await first.service.registerPasskey(account(), 'c', {} as never, 'k')).toEqual({
      passkeyId: 'passkey-new',
      recoveryCodes: ['CODE0', 'CODE1'],
    });

    const later = build({ passkeys: 1, recoveryCodes: 10 });
    expect(await later.service.registerPasskey(account(), 'c', {} as never, 'k')).toEqual({
      passkeyId: 'passkey-new',
      recoveryCodes: null,
    });
  });

  it('regenerates recovery codes for an account holding a factor', async () => {
    const { service } = build({ totpEnabled: true });
    expect(await service.regenerateRecoveryCodes(account())).toEqual(['CODE0', 'CODE1']);
  });
});

const required = () => new FakeConfig({ 'auth.business_2fa': 'required' });

describe('removing a passkey under a required policy', () => {
  it('allows it while an authenticator app remains', async () => {
    const { service, passkeys } = build({ config: required(), totpEnabled: true, passkeys: 1 });
    await service.removePasskey(account({ userType: 'business' }), 'passkey-0');
    expect(passkeys.remove).toHaveBeenCalledWith(USER, 'passkey-0');
  });

  it('refuses it when that passkey is the last factor', async () => {
    const { service, passkeys } = build({ config: required(), passkeys: 1 });
    const error = await refusal(
      service.removePasskey(account({ userType: 'business' }), 'passkey-0'),
    );
    expect(error.reason).toBe('last_factor');
    expect(passkeys.remove).not.toHaveBeenCalled();
  });

  it('skips the only-credential check when another passkey remains', async () => {
    const { service, passkeys, recoveryCodes } = build({
      config: required(),
      passkeys: 2,
      hasPassword: false,
      recoveryCodes: 5,
    });
    await service.removePasskey(account({ userType: 'business' }), 'passkey-1');

    expect(passkeys.remove).toHaveBeenCalledWith(USER, 'passkey-1');
    // One passkey still stands, so the codes still have something to recover to.
    expect(recoveryCodes.clear).not.toHaveBeenCalled();
  });
});
