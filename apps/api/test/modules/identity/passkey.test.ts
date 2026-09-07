/**
 * Passkeys: the relying party, the challenge, and the cloning check
 * (`AUTH-4`).
 *
 * `@simplewebauthn/server` is mocked here, and deliberately: producing a real
 * attestation would mean implementing an authenticator, and what that would
 * prove is that the library verifies signatures — which is the library's own
 * test suite's job. What is *this* codebase's job, and what breaks silently if
 * it regresses, is everything around the verification:
 *
 *  - the **relying party** is derived from configuration, never from the
 *    request's own `Host` header, and a wrong `rpId` invalidates every passkey;
 *  - the **challenge comes from the server** and is spent on presentation, so a
 *    captured assertion cannot be replayed;
 *  - the **signature counter must not go backwards** — unless it is zero, which
 *    is what a synced passkey reports;
 *  - a credential is **bound to its own account**, so one valid passkey cannot
 *    satisfy somebody else's challenge.
 *
 * The mock records what it was handed, which is how the first bullet is
 * asserted at all: `expectedOrigin` and `expectedRPID` are the two arguments
 * whose absence would be invisible in a passing flow and catastrophic in
 * production.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const verifyRegistrationResponse = vi.fn();
const verifyAuthenticationResponse = vi.fn();

vi.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: vi.fn(
    async (options: { rpID: string; excludeCredentials?: { id: string }[] }) => ({
      challenge: 'registration-challenge',
      rp: { id: options.rpID, name: 'JEIGER' },
      user: { id: 'x', name: 'someone', displayName: 'someone' },
      pubKeyCredParams: [],
      excludeCredentials: options.excludeCredentials ?? [],
    }),
  ),
  generateAuthenticationOptions: vi.fn(
    async (options: { rpID: string; allowCredentials?: { id: string }[] }) => ({
      challenge: 'authentication-challenge',
      rpId: options.rpID,
      allowCredentials: options.allowCredentials,
    }),
  ),
  verifyRegistrationResponse: (options: unknown) => verifyRegistrationResponse(options),
  verifyAuthenticationResponse: (options: unknown) => verifyAuthenticationResponse(options),
}));

const { UserPasskey } = await import(
  '../../../src/modules/identity/entities/user-passkey.entity.js'
);
const { MfaChallengeStore } = await import(
  '../../../src/modules/identity/mfa/mfa-challenge.store.js'
);
const { PasskeyService, PasskeyVerificationError } = await import(
  '../../../src/modules/identity/mfa/passkey.service.js'
);
const { WebAuthnRelyingParty } = await import(
  '../../../src/modules/identity/mfa/webauthn-relying-party.js'
);
const { FakeConfig, FakeOtpRedis } = await import('./support/fakes.js');

type Passkey = InstanceType<typeof UserPasskey>;

const USER = '11111111-2222-4333-8444-555555555555';
const OTHER = '22222222-2222-4333-8444-555555555555';
const CREDENTIAL = 'Y3JlZGVudGlhbC1pZA';

/** The rows, and the two lookups the service makes over them. */
class FakePasskeyRepository {
  rows: Passkey[] = [];

  create(values: Partial<Passkey>): Passkey {
    return Object.assign(new UserPasskey(), {
      id: `passkey-${String(this.rows.length)}`,
      createdAt: new Date(),
      lastUsedAt: null,
      ...values,
    });
  }

  async save(row: Passkey): Promise<Passkey> {
    this.rows.push(row);
    return row;
  }

  async find(options: { where: { userId: string } }): Promise<Passkey[]> {
    return this.rows.filter((row) => row.userId === options.where.userId);
  }

  async count(options: { where: { userId: string } }): Promise<number> {
    return (await this.find(options)).length;
  }

  async findOne(options: { where: { credentialId: string } }): Promise<Passkey | null> {
    return this.rows.find((row) => row.credentialId === options.where.credentialId) ?? null;
  }

  async update(where: { id: string }, values: Partial<Passkey>): Promise<{ affected: number }> {
    const row = this.rows.find((candidate) => candidate.id === where.id);
    if (row === undefined) return { affected: 0 };
    Object.assign(row, values);
    return { affected: 1 };
  }

  async delete(where: { id: string; userId: string }): Promise<{ affected: number }> {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => !(row.id === where.id && row.userId === where.userId));
    return { affected: before - this.rows.length };
  }
}

const assertion = () =>
  ({
    id: CREDENTIAL,
    rawId: CREDENTIAL,
    response: { clientDataJSON: 'c', authenticatorData: 'a', signature: 's' },
    clientExtensionResults: {},
    type: 'public-key',
  }) as never;

const registration = () =>
  ({
    id: CREDENTIAL,
    rawId: CREDENTIAL,
    response: { clientDataJSON: 'c', attestationObject: 'a' },
    authenticatorAttachment: 'platform',
    clientExtensionResults: {},
    type: 'public-key',
  }) as never;

const build = (config = new FakeConfig()) => {
  const repository = new FakePasskeyRepository();
  const redis = new FakeOtpRedis();
  const challenges = new MfaChallengeStore(redis as never);
  const relyingParty = new WebAuthnRelyingParty(config as never);
  const service = new PasskeyService(repository as never, challenges, relyingParty);
  return { service, repository, challenges, redis, relyingParty };
};

/** Register one passkey the short way, so the assertion tests have a subject. */
const withPasskey = async (
  service: InstanceType<typeof PasskeyService>,
  counter = 5,
): Promise<void> => {
  verifyRegistrationResponse.mockResolvedValueOnce({
    verified: true,
    registrationInfo: {
      fmt: 'none',
      aaguid: '00000000-0000-0000-0000-000000000000',
      credential: { id: CREDENTIAL, publicKey: new Uint8Array([1, 2, 3]), counter, transports: [] },
      credentialType: 'public-key',
      attestationObject: new Uint8Array(),
      userVerified: true,
      credentialDeviceType: 'multiDevice',
      credentialBackedUp: true,
      origin: 'https://jeiger.app',
    },
  });

  const options = await service.registrationOptions(USER, 'someone@example.com', 'Someone');
  await service.register(USER, options.challengeId, registration(), undefined);
};

beforeEach(() => {
  verifyRegistrationResponse.mockReset();
  verifyAuthenticationResponse.mockReset();
});

describe('WebAuthnRelyingParty', () => {
  it('derives the RP id and origin from the brand’s web base URL', async () => {
    const { relyingParty } = build(
      new FakeConfig({ 'notification.web_base_url': 'https://app.jeiger.test' }),
    );

    // Not from the request's `Host` header: a request arriving through a second
    // hostname would otherwise mint credentials nobody can use from the first.
    expect(await relyingParty.resolve(null)).toEqual({
      rpId: 'app.jeiger.test',
      rpName: 'JEIGER',
      origins: ['https://app.jeiger.test'],
    });
  });

  it('lets a deployment state its own, for a second domain or a native app', async () => {
    const { relyingParty } = build(
      new FakeConfig({
        'auth.webauthn': {
          rpName: 'Acme Dates',
          rpId: 'jeiger.app',
          origins: ['https://jeiger.app', 'android:apk-key-hash:abc'],
        },
      }),
    );

    const resolved = await relyingParty.resolve(null);
    expect(resolved.rpId).toBe('jeiger.app');
    expect(resolved.rpName).toBe('Acme Dates');
    // A native app sends no `https://` origin at all, which is why this is a
    // list a deployment states rather than one string derived from a URL.
    expect(resolved.origins).toContain('android:apk-key-hash:abc');
  });
});

describe('PasskeyService registration', () => {
  it('excludes the credentials the account already holds', async () => {
    const { service } = build();
    await withPasskey(service);

    const options = await service.registrationOptions(USER, 'someone@example.com', 'Someone');
    // Without this, one authenticator enrols twice and shows up as two devices
    // the user cannot tell apart.
    expect(options.options.excludeCredentials).toEqual([{ id: CREDENTIAL, transports: [] }]);
  });

  it('records the biometric-fallback flags the authenticator reported', async () => {
    const { service, repository } = build();
    await withPasskey(service);

    const stored = repository.rows[0];
    // `multi_device` + backed up: it survives a lost phone. A `single_device`
    // credential does not, and `MfaService` is what acts on the difference.
    expect(stored?.deviceType).toBe('multi_device');
    expect(stored?.backedUp).toBe(true);
    expect(stored?.attachment).toBe('platform');
    expect(stored?.label).toBe('This device');
  });

  it('refuses a challenge that was already answered', async () => {
    const { service } = build();
    const options = await service.registrationOptions(USER, 'someone@example.com', 'Someone');

    verifyRegistrationResponse.mockResolvedValue({ verified: false });
    await expect(
      service.register(USER, options.challengeId, registration(), undefined),
    ).rejects.toBeInstanceOf(PasskeyVerificationError);

    // The challenge is spent by being *answered*, right or wrong: keeping it
    // alive for a retry would let an attacker grind against one challenge.
    await expect(
      service.register(USER, options.challengeId, registration(), undefined),
    ).rejects.toMatchObject({ failure: 'challenge' });
  });

  it('refuses a challenge issued to a different account', async () => {
    const { service } = build();
    const options = await service.registrationOptions(OTHER, 'other@example.com', 'Other');

    await expect(
      service.register(USER, options.challengeId, registration(), undefined),
    ).rejects.toMatchObject({ failure: 'challenge' });
  });
});

describe('PasskeyService assertion', () => {
  const verified = (newCounter: number) => ({
    verified: true,
    authenticationInfo: {
      credentialID: CREDENTIAL,
      newCounter,
      userVerified: true,
      credentialDeviceType: 'multiDevice' as const,
      credentialBackedUp: true,
      origin: 'https://jeiger.app',
      rpID: 'jeiger.app',
    },
  });

  it('checks the stored challenge, the origin and the RP id — not the request', async () => {
    const { service } = build(
      new FakeConfig({ 'notification.web_base_url': 'https://app.jeiger.test' }),
    );
    await withPasskey(service);
    verifyAuthenticationResponse.mockResolvedValue(verified(6));

    const options = await service.authenticationOptions(USER);
    await service.verifyAssertion(options.challengeId, assertion(), USER);

    const passed = verifyAuthenticationResponse.mock.calls[0]?.[0] as {
      expectedChallenge: string;
      expectedOrigin: string[];
      expectedRPID: string;
    };
    // The three arguments whose absence is invisible in a passing flow and
    // catastrophic in production.
    expect(passed.expectedChallenge).toBe('authentication-challenge');
    expect(passed.expectedOrigin).toEqual(['https://app.jeiger.test']);
    expect(passed.expectedRPID).toBe('app.jeiger.test');
  });

  it('advances the counter and stamps the last use', async () => {
    const { service, repository } = build();
    await withPasskey(service, 5);
    verifyAuthenticationResponse.mockResolvedValue(verified(6));

    const options = await service.authenticationOptions(USER);
    const result = await service.verifyAssertion(options.challengeId, assertion(), USER);

    expect(result.userId).toBe(USER);
    expect(repository.rows[0]?.signCount).toBe('6');
    expect(repository.rows[0]?.lastUsedAt).not.toBeNull();
  });

  it('refuses a non-increasing counter as a possible clone', async () => {
    const { service } = build();
    await withPasskey(service, 5);
    verifyAuthenticationResponse.mockResolvedValue(verified(5));

    const options = await service.authenticationOptions(USER);
    await expect(
      service.verifyAssertion(options.challengeId, assertion(), USER),
    ).rejects.toMatchObject({ failure: 'counter' });
  });

  it('accepts a constant zero, which is what a synced passkey reports', async () => {
    const { service } = build();
    await withPasskey(service, 0);
    verifyAuthenticationResponse.mockResolvedValue(verified(0));

    const options = await service.authenticationOptions(USER);
    // Apple's passkeys never count. Refusing zero would refuse most of the
    // credentials this feature exists to support.
    await expect(
      service.verifyAssertion(options.challengeId, assertion(), USER),
    ).resolves.toMatchObject({ userId: USER });
  });

  it('will not let one account’s credential answer another’s challenge', async () => {
    const { service } = build();
    await withPasskey(service);
    verifyAuthenticationResponse.mockResolvedValue(verified(6));

    const options = await service.authenticationOptions(OTHER);
    await expect(
      service.verifyAssertion(options.challengeId, assertion(), OTHER),
    ).rejects.toMatchObject({ failure: 'unknown_credential' });
  });

  it('names no credentials in the passwordless flow', async () => {
    const { service } = build();
    await withPasskey(service);

    const options = await service.authenticationOptions(null);
    // Listing them would tell anyone who can type an address which account has
    // which passkeys.
    expect(options.options.allowCredentials).toBeUndefined();
  });

  it('spends the challenge, so a captured assertion cannot be replayed', async () => {
    const { service } = build();
    await withPasskey(service);
    verifyAuthenticationResponse.mockResolvedValue(verified(6));

    const options = await service.authenticationOptions(USER);
    await service.verifyAssertion(options.challengeId, assertion(), USER);

    verifyAuthenticationResponse.mockResolvedValue(verified(7));
    await expect(
      service.verifyAssertion(options.challengeId, assertion(), USER),
    ).rejects.toMatchObject({ failure: 'challenge' });
  });

  it('removes a passkey only from the account that owns it', async () => {
    const { service, repository } = build();
    await withPasskey(service);
    const id = repository.rows[0]?.id as string;

    expect(await service.remove(OTHER, id)).toBe(false);
    expect(await service.remove(USER, id)).toBe(true);
    expect(await service.countFor(USER)).toBe(0);
  });
});
