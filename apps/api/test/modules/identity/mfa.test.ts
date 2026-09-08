/* oxlint-disable no-await-in-loop -- the attempt budget is counted per call, so
   the loop that exhausts it has to make its calls one at a time; running them
   concurrently would assert nothing about the fifth attempt. */
/**
 * The second-factor policy and the login step-up (`AUTH-4`).
 *
 * This is where the *rules* live, as distinct from the three files that know
 * how to check one kind of proof. Six of them matter enough to break a release:
 *
 *  - a login that needs a factor produces **no session**;
 *  - `auth.business_2fa` governs business accounts and **never** consumers;
 *  - a wrong answer spends one of five attempts and the fifth ends the login;
 *  - removing the last factor under a `required` policy is refused;
 *  - removing the last *credential* is refused whatever the policy — the
 *    biometric-fallback rule;
 *  - recovery codes arrive with the first factor and leave with the last.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MfaChallengeStore } from '../../../src/modules/identity/mfa/mfa-challenge.store.js';
import { MfaService } from '../../../src/modules/identity/mfa/mfa.service.js';
import { PasskeyVerificationError } from '../../../src/modules/identity/mfa/passkey.service.js';
import { MFA_MAX_ATTEMPTS } from '../../../src/modules/identity/identity.constants.js';
import type { User } from '../../../src/modules/identity/entities/user.entity.js';
import { FakeConfig, FakeOtpRedis } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';

const account = (overrides: Partial<User> = {}): User =>
  ({
    id: USER,
    userType: 'consumer',
    country: null,
    displayName: 'Someone',
    ...overrides,
  }) as User;

interface Options {
  readonly totpEnabled?: boolean;
  readonly passkeys?: number;
  readonly recoveryCodes?: number;
  readonly hasPassword?: boolean;
  readonly socialIdentities?: number;
  readonly config?: FakeConfig;
  /** P13: the role keys `RbacService.rolesOf` answers with for this account. */
  readonly internalRoles?: readonly string[];
}

const build = (options: Options = {}) => {
  const state = {
    totpEnabled: options.totpEnabled ?? false,
    passkeys: options.passkeys ?? 0,
    recoveryCodes: options.recoveryCodes ?? 0,
  };

  const totp = {
    isEnabled: vi.fn(async () => state.totpEnabled),
    confirmedFor: vi.fn(async () => (state.totpEnabled ? {} : null)),
    begin: vi.fn(async (_id: string, label: string, issuer: string) => ({
      secret: 'A'.repeat(32),
      otpauthUri: `otpauth://totp/${issuer}:${label}`,
      label,
      issuer,
      digits: 6,
      period: 30,
      expiresAt: new Date(Date.now() + 900_000),
    })),
    confirm: vi.fn(async (_id: string, code: string) => {
      if (code !== '123456') return false;
      state.totpEnabled = true;
      return true;
    }),
    verify: vi.fn(async (_id: string, code: string) => state.totpEnabled && code === '123456'),
    remove: vi.fn(async () => {
      const had = state.totpEnabled;
      state.totpEnabled = false;
      return had;
    }),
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
      challengeId: 'challenge',
      expiresAt: new Date(),
      options: {},
    })),
    authenticationOptions: vi.fn(async () => ({
      challengeId: 'challenge',
      expiresAt: new Date(),
      options: {},
    })),
    register: vi.fn(async () => {
      state.passkeys += 1;
      return { id: `passkey-${String(state.passkeys)}` };
    }),
    verifyAssertion: vi.fn(async () => ({ userId: USER })),
    remove: vi.fn(async () => {
      state.passkeys -= 1;
      return true;
    }),
  };

  const recoveryCodes = {
    remaining: vi.fn(async () => state.recoveryCodes),
    regenerate: vi.fn(async () => {
      state.recoveryCodes = 10;
      return Array.from({ length: 10 }, (_value, index) => `CODE${String(index)}`);
    }),
    consume: vi.fn(async (_id: string, code: string) => {
      if (code !== 'RECOVER' || state.recoveryCodes === 0) return false;
      state.recoveryCodes -= 1;
      return true;
    }),
    clear: vi.fn(async () => {
      state.recoveryCodes = 0;
    }),
  };

  const redis = new FakeOtpRedis();
  const service = new MfaService(
    {
      findOne: async () => ((options.hasPassword ?? true) ? { userId: USER } : null),
    } as never,
    totp as never,
    passkeys as never,
    recoveryCodes as never,
    new MfaChallengeStore(redis as never),
    {
      listFor: async () => Array.from({ length: options.socialIdentities ?? 0 }, () => ({})),
    } as never,
    { emailOf: () => 'someone@example.com', phoneOf: () => null } as never,
    (options.config ?? new FakeConfig()) as never,
    // P13's `RbacService`: whether the account holds an internal role, which is
    // what `security.mfa_required_for_internal_roles` governs.
    { rolesOf: async () => options.internalRoles ?? [] } as never,
    { record: vi.fn(async () => {}) } as never,
  );

  return { service, state, totp, passkeys, recoveryCodes, redis };
};

const context = () => ({
  ip: '203.0.113.7',
  userAgent: 'vitest',
  deviceId: undefined,
  platform: undefined,
  country: undefined,
  locale: undefined,
});

beforeEach(() => {
  vi.useRealTimers();
});

describe('the policy', () => {
  it('never demands a factor of a consumer, whatever the business rule says', async () => {
    const { service } = build({ config: new FakeConfig({ 'auth.business_2fa': 'required' }) });
    // PRD AUTH-4 says "optional for consumers" in as many words, and the key is
    // named for the audience it governs.
    expect(await service.policyFor(account())).toBe('optional');
  });

  it('reads auth.business_2fa for a business account', async () => {
    const { service } = build({ config: new FakeConfig({ 'auth.business_2fa': 'required' }) });
    expect(await service.policyFor(account({ userType: 'business' }))).toBe('required');

    const { service: relaxed } = build();
    expect(await relaxed.policyFor(account({ userType: 'business' }))).toBe('optional');
  });

  it('reports setupRequired without enforcing it at the door', async () => {
    const { service } = build({ config: new FakeConfig({ 'auth.business_2fa': 'required' }) });
    const status = await service.status(account({ userType: 'business' }));

    // Refusing the login instead would lock out every business account created
    // before the policy was turned on — out of the very screen where they would
    // enrol.
    expect(status.setupRequired).toBe(true);
    expect(await service.challengeFor(account({ userType: 'business' }), context())).toBeNull();
  });
});

describe('the step-up', () => {
  it('lets a login through untouched when nothing is enrolled', async () => {
    const { service } = build();
    expect(await service.challengeFor(account(), context())).toBeNull();
  });

  it('offers exactly what the account can answer with', async () => {
    const { service } = build({ totpEnabled: true, passkeys: 2, recoveryCodes: 10 });
    const issued = await service.challengeFor(account(), context());
    const described = await service.describeChallenge(issued as never);

    expect(described.mfaRequired).toBe(true);
    expect(described.methods).toEqual(['passkey', 'totp', 'recovery_code']);
    expect(described.attemptsRemaining).toBe(MFA_MAX_ATTEMPTS);
    // It never names which passkeys: the account's devices are not something a
    // password alone should reveal.
    expect(JSON.stringify(described)).not.toContain('passkey-0');
  });

  it('does not offer a recovery code as the only way in', async () => {
    // Codes on an account with no other factor are a second password.
    const { service } = build({ recoveryCodes: 10 });
    expect(await service.challengeFor(account(), context())).toBeNull();
  });

  it('carries the login’s own request context, not the code submission’s', async () => {
    const { service } = build({ totpEnabled: true });
    const issued = await service.challengeFor(account(), context());

    // The device list records where the sign-in *started*, which is what makes
    // "signed in from a new device" mean anything.
    expect(issued?.record.ip).toBe('203.0.113.7');
    expect(issued?.record.userAgent).toBe('vitest');
  });

  it('accepts a valid code once and spends the pending login', async () => {
    const { service } = build({ totpEnabled: true });
    const issued = await service.challengeFor(account(), context());
    const token = (issued as { mfaToken: string }).mfaToken;

    expect((await service.verifyCode(token, 'totp', '123456')).userId).toBe(USER);
    // Single-use: the same token cannot open a second session.
    await expect(service.verifyCode(token, 'totp', '123456')).rejects.toMatchObject({
      reason: 'challenge_unknown',
    });
  });

  it('accepts a recovery code, and spends it', async () => {
    const { service, state } = build({ totpEnabled: true, recoveryCodes: 10 });
    const issued = await service.challengeFor(account(), context());

    await service.verifyCode((issued as { mfaToken: string }).mfaToken, 'recovery_code', 'RECOVER');
    expect(state.recoveryCodes).toBe(9);
  });

  it('spends an attempt per wrong answer and ends the login on the fifth', async () => {
    const { service } = build({ totpEnabled: true });
    const issued = await service.challengeFor(account(), context());
    const token = (issued as { mfaToken: string }).mfaToken;

    for (let attempt = 1; attempt < MFA_MAX_ATTEMPTS; attempt += 1) {
      await expect(service.verifyCode(token, 'totp', '000000')).rejects.toMatchObject({
        reason: 'invalid',
      });
    }
    await expect(service.verifyCode(token, 'totp', '000000')).rejects.toMatchObject({
      reason: 'attempts_exhausted',
    });
    // And the pending login is gone, so the right code no longer helps: the
    // password has to be entered again.
    await expect(service.verifyCode(token, 'totp', '123456')).rejects.toMatchObject({
      reason: 'challenge_unknown',
    });
  });

  it('tells "expired", "spent" and "never existed" apart for nobody', async () => {
    const { service } = build({ totpEnabled: true });
    await expect(service.verifyCode('a'.repeat(43), 'totp', '123456')).rejects.toMatchObject({
      reason: 'challenge_unknown',
    });
  });

  it('counts a failed passkey assertion against the same budget', async () => {
    const { service, passkeys } = build({ totpEnabled: true, passkeys: 1 });
    const issued = await service.challengeFor(account(), context());
    const token = (issued as { mfaToken: string }).mfaToken;

    passkeys.verifyAssertion.mockRejectedValueOnce(new PasskeyVerificationError('verification'));
    await expect(service.verifyPasskey(token, 'challenge', {} as never)).rejects.toMatchObject({
      reason: 'invalid',
    });
  });
});

describe('enrolment', () => {
  it('hands over recovery codes with the first factor', async () => {
    const { service, state } = build();
    const result = await service.confirmTotp(account(), '123456');

    // A second factor with no recovery path is one lost phone away from a
    // support ticket nobody can answer.
    expect(result.recoveryCodes).toHaveLength(10);
    expect(state.recoveryCodes).toBe(10);
  });

  it('does not silently replace a set the account already printed', async () => {
    const { service } = build({ passkeys: 1, recoveryCodes: 10 });
    expect((await service.confirmTotp(account(), '123456')).recoveryCodes).toBeNull();
  });

  it('refuses a second authenticator while one is confirmed', async () => {
    const { service } = build({ totpEnabled: true });
    // Replacing a working authenticator silently would be a takeover primitive
    // for anyone holding a live session.
    await expect(service.beginTotp(account())).rejects.toMatchObject({
      reason: 'already_enrolled',
    });
  });

  it('names the account in the authenticator app, so several are distinguishable', async () => {
    const { service, totp } = build();
    await service.beginTotp(account());
    expect(totp.begin.mock.calls[0]?.[1]).toBe('someone@example.com');
  });

  it('refuses passkeys when the brand has them switched off', async () => {
    const { service } = build({ config: new FakeConfig({ 'auth.passkeys_enabled': false }) });
    await expect(service.passkeyRegistrationOptions(account())).rejects.toMatchObject({
      reason: 'unavailable',
    });
  });

  it('will not generate recovery codes for an account with nothing to recover past', async () => {
    const { service } = build();
    await expect(service.regenerateRecoveryCodes(account())).rejects.toMatchObject({
      reason: 'not_enrolled',
    });
  });
});

describe('removal', () => {
  it('demands proof of possession, not just a session', async () => {
    const { service } = build({ totpEnabled: true });
    // Turning a factor off is the first thing somebody with a stolen device
    // would do.
    await expect(service.removeTotp(account(), '000000')).rejects.toMatchObject({
      reason: 'invalid',
    });
    await expect(service.removeTotp(account(), '123456')).resolves.toBeUndefined();
  });

  it('accepts a recovery code from somebody who genuinely lost the phone', async () => {
    const { service, state } = build({ totpEnabled: true, recoveryCodes: 10 });
    await service.removeTotp(account(), 'RECOVER');
    expect(state.totpEnabled).toBe(false);
  });

  it('refuses to leave a required account with no factor', async () => {
    const { service } = build({
      totpEnabled: true,
      config: new FakeConfig({ 'auth.business_2fa': 'required' }),
    });

    await expect(
      service.removeTotp(account({ userType: 'business' }), '123456'),
    ).rejects.toMatchObject({ reason: 'last_factor' });
  });

  it('does not spend a recovery code on a removal it was going to refuse', async () => {
    const { service, state } = build({
      totpEnabled: true,
      recoveryCodes: 10,
      config: new FakeConfig({ 'auth.business_2fa': 'required' }),
    });

    await expect(
      service.removeTotp(account({ userType: 'business' }), 'RECOVER'),
    ).rejects.toMatchObject({ reason: 'last_factor' });
    // The policy check runs before the proof, so the user still has ten.
    expect(state.recoveryCodes).toBe(10);
  });

  it('allows it when another factor remains', async () => {
    const { service } = build({
      totpEnabled: true,
      passkeys: 1,
      config: new FakeConfig({ 'auth.business_2fa': 'required' }),
    });

    await expect(
      service.removeTotp(account({ userType: 'business' }), '123456'),
    ).resolves.toBeUndefined();
  });

  it('refuses to remove the passkey that is the account’s only credential', async () => {
    const { service } = build({ passkeys: 1, hasPassword: false, socialIdentities: 0 });

    // The `AUTH-4` biometric-fallback rule: a single-device passkey is one
    // dropped phone away from an unrecoverable account, so the platform will not
    // help somebody delete their last alternative to it.
    await expect(service.removePasskey(account(), 'passkey-0')).rejects.toMatchObject({
      reason: 'last_factor',
    });
  });

  it('allows it once there is a password or a linked provider', async () => {
    const { service } = build({ passkeys: 1, hasPassword: true });
    await expect(service.removePasskey(account(), 'passkey-0')).resolves.toBeUndefined();

    const { service: social } = build({ passkeys: 1, hasPassword: false, socialIdentities: 1 });
    await expect(social.removePasskey(account(), 'passkey-0')).resolves.toBeUndefined();
  });

  it('answers the same for another account’s passkey as for one that does not exist', async () => {
    const { service } = build({ passkeys: 1 });
    await expect(service.removePasskey(account(), 'passkey-999')).rejects.toMatchObject({
      reason: 'not_enrolled',
    });
  });

  it('drops the recovery codes once nothing is left to recover', async () => {
    const { service, state, recoveryCodes } = build({ totpEnabled: true, recoveryCodes: 10 });
    await service.removeTotp(account(), '123456');

    expect(recoveryCodes.clear).toHaveBeenCalledWith(USER);
    expect(state.recoveryCodes).toBe(0);
  });

  it('keeps them while another factor stands', async () => {
    const { service, recoveryCodes } = build({ totpEnabled: true, passkeys: 1, recoveryCodes: 10 });
    await service.removeTotp(account(), '123456');
    expect(recoveryCodes.clear).not.toHaveBeenCalled();
  });
});

describe('status', () => {
  it('reports what is enrolled without naming a credential id', async () => {
    const { service } = build({ totpEnabled: true, passkeys: 1, recoveryCodes: 7 });
    const status = await service.status(account());

    expect(status).toMatchObject({
      totpEnabled: true,
      recoveryCodesRemaining: 7,
      policy: 'optional',
      setupRequired: false,
      passkeysAvailable: true,
    });
    expect(status.passkeys).toHaveLength(1);
    expect(JSON.stringify(status.passkeys)).not.toContain('credentialId');
  });
});
