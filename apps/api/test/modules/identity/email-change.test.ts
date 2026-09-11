/**
 * Moving an account to a different email address (`AUTH-3`, P30).
 *
 * The rules that decide whether somebody can take an account by changing where
 * its password-reset mail goes:
 *
 *  - the password is **re-entered**, and a social-only account is not blocked
 *    by a credential it does not have;
 *  - **nothing changes when the change is asked for** — no column is written
 *    until the link is clicked, because an address adopted before it is proved
 *    reachable is a typo that locks somebody out permanently;
 *  - the address is read from the **token row**, never from the confirm call,
 *    so a link issued for one address cannot move the account to another;
 *  - asking about a **taken address is indistinguishable** from asking about a
 *    free one — same answer, same work, no mail;
 *  - the **old address is warned**, which is the half of this an attacker who
 *    has the session but not the inbox cannot suppress;
 *  - confirming **ends every session**, because the credential moved;
 *  - the activity trail records both halves and **neither address**.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';

import {
  EmailChangeService,
  EmailChangeUnavailableError,
} from '../../../src/modules/identity/account/email-change.service.js';
import { BlindIndex } from '../../../src/modules/identity/crypto/blind-index.js';
import { PasswordHasher } from '../../../src/modules/identity/crypto/password-hasher.js';
import { RequestFingerprint } from '../../../src/modules/identity/crypto/request-fingerprint.js';
import type { User } from '../../../src/modules/identity/entities/user.entity.js';
import {
  InvalidCredentialsError,
  SingleUseTokenRejectedError,
} from '../../../src/modules/identity/identity.types.js';
import { FakeConfig, realKeyMaterial } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';
const PASSWORD = 'correct horse battery staple';
const CURRENT = 'old@example.test';
const WANTED = 'new@example.test';

let hasher: PasswordHasher;
let fingerprint: RequestFingerprint;
let blindIndex: BlindIndex;
let passwordHash: string;

beforeAll(async () => {
  const material = realKeyMaterial();
  await material.ready;
  hasher = new PasswordHasher(new FakeConfig() as never);
  fingerprint = new RequestFingerprint(material.keys);
  blindIndex = new BlindIndex(material.keys);
  passwordHash = await hasher.hash(PASSWORD);
});

const context = () => ({
  ip: '203.0.113.7',
  userAgent: 'vitest',
  deviceId: undefined,
  platform: undefined,
  country: undefined,
  locale: undefined,
});

const account = (overrides: Partial<User> = {}): User =>
  ({
    id: USER,
    userType: 'consumer',
    country: null,
    locale: null,
    displayName: 'Ada',
    status: 'active',
    ...overrides,
  }) as User;

/**
 * Everything around the service, recorded.
 *
 * `issued` is what the token service was handed, which is how the tests assert
 * that the *address* was sealed onto the row rather than kept anywhere else.
 */
function harness(
  options: {
    readonly hasPassword?: boolean;
    readonly emailTaken?: boolean;
    readonly pendingClaim?: boolean;
    readonly currentEmail?: string | null;
  } = {},
) {
  const issued: { userId: string; purpose: string; payload?: { value: string; index: string } }[] =
    [];
  const setVerifiedEmail = vi.fn(async () => {});
  const revokeAll = vi.fn(async () => 3);
  const recorded: { action: string; outcome?: string; detail?: string | null }[] = [];
  const mails: { kind: string; to?: string }[] = [];

  const currentEmail = options.currentEmail === undefined ? CURRENT : options.currentEmail;

  const tokens = {
    issue: vi.fn(
      async (
        userId: string,
        purpose: string,
        _ipHash: string | null,
        payload?: { value: string; index: string },
      ) => {
        issued.push({ userId, purpose, ...(payload === undefined ? {} : { payload }) });
        return {
          token: 'token-value',
          expiresAt: new Date('2026-09-12T10:00:00.000Z'),
          ttlMinutes: 1_440,
        };
      },
    ),
    consumeWithPayload: vi.fn(async () => ({ userId: USER, payload: WANTED })),
    payloadIsClaimed: vi.fn(async () => options.pendingClaim === true),
  };

  const service = new EmailChangeService(
    {
      findOne: vi.fn(async () =>
        options.hasPassword === false ? null : { userId: USER, passwordHash },
      ),
    } as never,
    {
      emailOf: () => currentEmail,
      findByEmailIndex: vi.fn(async () => (options.emailTaken === true ? account() : null)),
      setVerifiedEmail,
    } as never,
    hasher,
    blindIndex,
    tokens as never,
    {
      sendEmailChange: vi.fn(async (_user: User, to: string) => {
        mails.push({ kind: 'change', to });
      }),
      sendSecurityAlert: vi.fn(async () => {
        mails.push({ kind: 'alert' });
      }),
    } as never,
    { revokeAll } as never,
    {
      record: vi.fn(async (entry: { action: string; outcome?: string; detail?: string | null }) => {
        recorded.push(entry);
      }),
    } as never,
    fingerprint,
  );

  return { service, tokens, issued, setVerifiedEmail, revokeAll, recorded, mails };
}

describe('asking to change an address', () => {
  it('re-asks for the password and refuses the wrong one', async () => {
    const { service, issued, mails } = harness();

    await expect(service.request(account(), WANTED, 'not-it', context())).rejects.toThrow(
      InvalidCredentialsError,
    );

    // Nothing was issued and nothing was sent: the refusal happens first.
    expect(issued).toEqual([]);
    expect(mails).toEqual([]);
  });

  it('does not demand a password from an account that has none', async () => {
    const { service, issued } = harness({ hasPassword: false });

    await expect(service.request(account(), WANTED, undefined, context())).resolves.toMatchObject({
      expiresAt: expect.any(String),
    });
    expect(issued).toHaveLength(1);
  });

  it('seals the new address onto the token row, and writes no column', async () => {
    const { service, issued, setVerifiedEmail } = harness();

    await service.request(account(), WANTED, PASSWORD, context());

    expect(issued).toEqual([
      {
        userId: USER,
        purpose: 'email_change',
        payload: { value: WANTED, index: blindIndex.forEmail(WANTED) },
      },
    ]);
    // The account still has the address it started with.
    expect(setVerifiedEmail).not.toHaveBeenCalled();
  });

  it('mails the new address and warns the old one', async () => {
    const { service, mails } = harness();

    await service.request(account(), WANTED, PASSWORD, context());

    expect(mails).toEqual([{ kind: 'change', to: WANTED }, { kind: 'alert' }]);
  });

  it('answers a taken address exactly as it answers a free one, and sends nothing', async () => {
    const free = harness();
    const taken = harness({ emailTaken: true });

    const freeAnswer = await free.service.request(account(), WANTED, PASSWORD, context());
    const takenAnswer = await taken.service.request(account(), WANTED, PASSWORD, context());

    // Same shape, same keys — the only thing a caller could compare.
    expect(Object.keys(takenAnswer)).toEqual(Object.keys(freeAnswer));
    expect(takenAnswer.expiresAt).toBe(freeAnswer.expiresAt);

    // And a token row either way, so the two cannot be told apart by timing
    // or by the rate limiter's behaviour.
    expect(taken.issued).toHaveLength(1);
    expect(taken.mails).toEqual([]);
  });

  it('treats an address somebody else is already moving to as taken', async () => {
    const { service, mails, tokens } = harness({ pendingClaim: true });

    await service.request(account(), WANTED, PASSWORD, context());

    expect(tokens.payloadIsClaimed).toHaveBeenCalledWith(
      'email_change',
      blindIndex.forEmail(WANTED),
    );
    expect(mails).toEqual([]);
  });

  it('sends nothing when the address asked for is the one already held', async () => {
    const { service, mails } = harness({ currentEmail: WANTED.toUpperCase() });

    await service.request(account(), WANTED, PASSWORD, context());

    // Normalised through the blind index, so a capitalisation change is the
    // same address rather than a move to a "new" one.
    expect(mails).toEqual([]);
  });

  it('records the request without either address', async () => {
    const { service, recorded } = harness();

    await service.request(account(), WANTED, PASSWORD, context());

    expect(recorded).toEqual([
      {
        userId: USER,
        action: 'email_change_requested',
        outcome: 'success',
        context: context(),
        detail: null,
      },
    ]);
    expect(JSON.stringify(recorded)).not.toContain(WANTED);
    expect(JSON.stringify(recorded)).not.toContain(CURRENT);
  });
});

describe('confirming a change', () => {
  it('takes the address from the token row, not from the caller', async () => {
    const { service, tokens, setVerifiedEmail } = harness();

    const result = await service.confirm('token-value', context());

    expect(tokens.consumeWithPayload).toHaveBeenCalledWith('email_change', 'token-value');
    expect(setVerifiedEmail).toHaveBeenCalledWith(USER, WANTED);
    expect(result.email).toBe(WANTED);
  });

  it('ends every session, including the one that asked', async () => {
    const { service, revokeAll } = harness();

    const result = await service.confirm('token-value', context());

    // No `except`: a third argument here would leave the asking device signed
    // in under a credential that has moved.
    expect(revokeAll).toHaveBeenCalledWith(USER, 'email_changed');
    expect(result.sessionsRevoked).toBe(3);
  });

  it('refuses a spent, expired or unknown link the same way', async () => {
    const { service, tokens, setVerifiedEmail } = harness();
    tokens.consumeWithPayload.mockRejectedValue(new SingleUseTokenRejectedError('consumed'));

    await expect(service.confirm('token-value', context())).rejects.toThrow(
      SingleUseTokenRejectedError,
    );
    expect(setVerifiedEmail).not.toHaveBeenCalled();
  });

  it('refuses when the address was registered by somebody else meanwhile', async () => {
    const { service, setVerifiedEmail, recorded } = harness({ emailTaken: true });

    await expect(service.confirm('token-value', context())).rejects.toThrow(
      EmailChangeUnavailableError,
    );

    expect(setVerifiedEmail).not.toHaveBeenCalled();
    expect(recorded).toEqual([
      {
        userId: USER,
        action: 'email_changed',
        outcome: 'failure',
        context: context(),
        detail: 'address_unavailable',
      },
    ]);
  });

  it('refuses a row that carries no address rather than succeeding emptily', async () => {
    const { service, tokens, setVerifiedEmail } = harness();
    tokens.consumeWithPayload.mockResolvedValue({
      userId: USER,
      payload: null as unknown as string,
    });

    await expect(service.confirm('token-value', context())).rejects.toThrow(/carried no address/u);
    expect(setVerifiedEmail).not.toHaveBeenCalled();
  });
});
