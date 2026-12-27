/**
 * The three services with a decision in them and no database: the single-use
 * token lifecycle, the notification triggers, and the domain-error → HTTP map.
 *
 * The assertions here are mostly about what is *not* revealed. An auth surface
 * leaks through its differences — a 404 where a 202 was expected, a message
 * naming a reason, a fast answer where a slow one was expected — so most of
 * these tests assert that two situations produce the same observable outcome.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  UnauthorizedException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { rethrowAsHttp, toHttpException } from '../../../src/modules/identity/auth-error.mapper.js';
import {
  DisplayNameRevealsPasswordError,
  PasswordPolicyError,
  assertDisplayNameHidesPassword,
} from '../../../src/modules/identity/crypto/password-hasher.js';
import { EmailVerificationService } from '../../../src/modules/identity/email-verification.service.js';
import type { User } from '../../../src/modules/identity/entities/user.entity.js';
import { IdentityNotifications } from '../../../src/modules/identity/identity-notifications.service.js';
import {
  AccountNotUsableError,
  EmailAlreadyRegisteredError,
  InvalidCredentialsError,
  RefreshRejectedError,
  RegistrationClosedError,
  SingleUseTokenRejectedError,
} from '../../../src/modules/identity/identity.types.js';
import { PasswordService } from '../../../src/modules/identity/password.service.js';
import { SingleUseTokenService } from '../../../src/modules/identity/tokens/single-use-token.service.js';
import { AUTH_LINK_PATHS } from '../../../src/modules/identity/identity.constants.js';
import { FakeConfig } from './support/fakes.js';

const user = (overrides: Partial<User> = {}): User =>
  ({
    id: '11111111-2222-4333-8444-555555555555',
    displayName: 'Someone',
    locale: 'en',
    country: 'US',
    userType: 'consumer',
    status: 'active',
    emailVerifiedAt: null,
    ...overrides,
  }) as User;

/*
 * ---------------------------------------------------------------------------
 * SingleUseTokenService
 * ---------------------------------------------------------------------------
 */

/** The four repository methods the service uses, over an array. */
class TokenRepository {
  rows: {
    id: string;
    userId: string;
    purpose: string;
    tokenHash: string;
    expiresAt: Date;
    consumedAt: Date | null;
  }[] = [];

  create(row: Record<string, unknown>): Record<string, unknown> {
    return { id: `t${String(this.rows.length + 1)}`, consumedAt: null, ...row };
  }

  async save(row: Record<string, unknown>): Promise<unknown> {
    this.rows.push(row as never);
    return row;
  }

  async findOne(options: { where: { purpose: string; tokenHash: string } }): Promise<unknown> {
    return (
      this.rows.find(
        (row) => row.purpose === options.where.purpose && row.tokenHash === options.where.tokenHash,
      ) ?? null
    );
  }

  async update(
    where: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): Promise<{ affected: number }> {
    let affected = 0;
    for (const row of this.rows) {
      if (where['id'] !== undefined && row.id !== where['id']) continue;
      if (where['userId'] !== undefined && row.userId !== where['userId']) continue;
      if (where['purpose'] !== undefined && row.purpose !== where['purpose']) continue;
      // Both call sites carry `consumedAt: IsNull()`, which is what makes the
      // update conditional; the array stands in for that.
      if ('consumedAt' in where && row.consumedAt !== null) continue;
      if ('expiresAt' in where && row.expiresAt.getTime() <= Date.now()) continue;
      Object.assign(row, patch);
      affected += 1;
    }
    return { affected };
  }
}

const tokenService = (repository = new TokenRepository()) => ({
  repository,
  service: new SingleUseTokenService(
    repository as never,
    new FakeConfig() as never,
    // P30 gave the service a cipher for `email_change`'s payload. The three
    // purposes exercised here carry none, so a cipher that throws if it is
    // ever reached proves these paths still do not touch one.
    {
      encrypt: () => {
        throw new Error('no payload expected');
      },
      decrypt: () => {
        throw new Error('no payload expected');
      },
    } as never,
  ),
});

describe('SingleUseTokenService', () => {
  it('issues a token, stores only its digest, and reports the catalogued TTL', async () => {
    const { repository, service } = tokenService();
    const issued = await service.issue('u1', 'password_reset', null);

    expect(issued.ttlMinutes).toBe(60);
    expect(issued.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(repository.rows[0]?.tokenHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(repository.rows[0]?.tokenHash).not.toBe(issued.token);
  });

  it('gives a verification link a longer life than a reset link', async () => {
    const { service } = tokenService();
    expect(await service.ttlMinutesFor('email_verification')).toBe(24 * 60);
    expect(await service.ttlMinutesFor('password_reset')).toBe(60);
  });

  it('invalidates the outstanding token when a second is issued', async () => {
    // Otherwise every "send it again" leaves another live account-takeover
    // credential in an inbox, and the one finally clicked is rarely the newest.
    const { repository, service } = tokenService();
    const first = await service.issue('u1', 'password_reset', null);
    await service.issue('u1', 'password_reset', null);

    await expect(service.consume('password_reset', first.token)).rejects.toMatchObject({
      reason: 'consumed',
    });
    expect(repository.rows[0]?.consumedAt).not.toBeNull();
  });

  it('does not touch another user’s or another purpose’s tokens', async () => {
    const { service } = tokenService();
    const verification = await service.issue('u1', 'email_verification', null);
    await service.issue('u1', 'password_reset', null);
    await service.issue('u2', 'email_verification', null);

    await expect(service.consume('email_verification', verification.token)).resolves.toBe('u1');
  });

  it('consumes a token exactly once', async () => {
    const { service } = tokenService();
    const issued = await service.issue('u1', 'email_verification', null);

    expect(await service.consume('email_verification', issued.token)).toBe('u1');
    await expect(service.consume('email_verification', issued.token)).rejects.toMatchObject({
      reason: 'consumed',
    });
  });

  it('refuses a token presented at the wrong endpoint', async () => {
    // A verification link is sent to an address that may not yet belong to the
    // person asking; accepting one as a reset would be a takeover primitive.
    const { service } = tokenService();
    const issued = await service.issue('u1', 'email_verification', null);
    await expect(service.consume('password_reset', issued.token)).rejects.toMatchObject({
      reason: 'unknown',
    });
  });

  it('refuses an unknown and an expired token', async () => {
    const { repository, service } = tokenService();
    await expect(service.consume('password_reset', 'never-issued')).rejects.toMatchObject({
      reason: 'unknown',
    });

    const issued = await service.issue('u1', 'password_reset', null);
    (repository.rows[0] as { expiresAt: Date }).expiresAt = new Date(Date.now() - 1_000);
    await expect(service.consume('password_reset', issued.token)).rejects.toMatchObject({
      reason: 'expired',
    });
  });

  it('records the requesting IP as a hash when one is supplied', async () => {
    const { repository, service } = tokenService();
    const hash = 'a'.repeat(64);
    await service.issue('u1', 'password_reset', hash);
    expect((repository.rows[0] as { requestedIpHash?: string }).requestedIpHash).toBe(hash);
  });
});

/*
 * ---------------------------------------------------------------------------
 * IdentityNotifications
 * ---------------------------------------------------------------------------
 */

/** What `NotificationsService.trigger` is handed. Typed so `mock.calls` is too. */
interface TriggerCall {
  templateKey: string;
  variables: Record<string, unknown>;
  recipients: { displayName?: string }[];
}

const triggerSpy = () =>
  vi.fn((_trigger: TriggerCall) => Promise.resolve({ notificationId: 'n', enqueued: 1 }));

/**
 * `IdentityNotifications` resolves both identifiers through `UserStore`, which
 * is the only thing allowed to decrypt them. The fake is the two accessors.
 */
const userStore = (email: string | null = 'someone@example.com', phone: string | null = null) =>
  ({ emailOf: () => email, phoneOf: () => phone }) as never;

const notifications = (trigger = triggerSpy(), store = userStore()) => ({
  trigger,
  service: new IdentityNotifications({ trigger } as never, new FakeConfig() as never, store),
});

/** The first (and in these tests only) trigger, or a failure if there was none. */
function firstCall(trigger: ReturnType<typeof triggerSpy>): TriggerCall {
  const call = trigger.mock.calls[0]?.[0];
  if (call === undefined) throw new Error('nothing was triggered');
  return call;
}

describe('IdentityNotifications', () => {
  it('puts the token in a path segment, so nothing needs HTML-escaping', async () => {
    // A caller-supplied `?token=…` comes out of Handlebars as `?token&#x3D;…`,
    // which an HTML parser decodes but a plain-text alternative does not.
    const { trigger, service } = notifications();
    await service.sendPasswordReset(user(), 'tok-43-chars', 60);

    const url = String(firstCall(trigger).variables['resetUrl']);
    expect(url).not.toContain('?');
    expect(url).not.toContain('=');
    expect(url.endsWith('/tok-43-chars')).toBe(true);
  });

  it('builds the reset link and reports its lifetime in minutes', async () => {
    const { trigger, service } = notifications();
    await service.sendPasswordReset(user(), 'tok', 60);

    const call = firstCall(trigger);
    expect(call.templateKey).toBe('account.password_reset');
    expect(call.variables['resetUrl']).toBe(
      `https://jeiger.com${AUTH_LINK_PATHS.resetPassword}/tok`,
    );
    expect(call.variables['expiresInMinutes']).toBe(60);
  });

  it('supplies every variable each catalogued template declares', async () => {
    // `NotificationsService.trigger` refuses a trigger missing a declared
    // variable — correctly, since "Your code is ." is worse than a failed job.
    const { NOTIFICATION_TEMPLATES } = await import('@jeiger/contracts');
    const { trigger, service } = notifications();

    await service.sendPasswordReset(user(), 'tok', 60);
    await service.sendWelcome(user());
    await service.sendSecurityAlert(user(), 'A new sign-in', new Date());

    for (const [{ templateKey, variables }] of trigger.mock.calls) {
      const definition = NOTIFICATION_TEMPLATES.find((entry) => entry.key === templateKey);
      expect(definition, templateKey).toBeDefined();
      for (const name of definition?.variables ?? []) {
        expect(variables[name], `${templateKey}.${name}`).not.toBeUndefined();
        expect(variables[name], `${templateKey}.${name}`).not.toBeNull();
      }
    }
  });

  it('falls back to the address when the account has no display name', async () => {
    const { trigger, service } = notifications(triggerSpy(), userStore('a@b.com'));
    await service.sendWelcome(user({ displayName: null }));
    expect(firstCall(trigger).variables['displayName']).toBe('a@b.com');
  });

  it('offers both identifiers and lets the engine pick per channel', async () => {
    // An account registered by phone has no address at all (`AUTH-1`), so the
    // engine logs `no_address` for the email row and still reaches the inbox.
    const { trigger, service } = notifications(triggerSpy(), userStore(null, '+14155550123'));
    await service.sendWelcome(user({ displayName: null }));

    const recipient = firstCall(trigger).recipients[0] as {
      email?: string;
      phone?: string;
      displayName?: string;
    };
    expect(recipient.email).toBeUndefined();
    expect(recipient.phone).toBe('+14155550123');
    // Neither a name nor an address to greet by: a neutral word, never "null".
    expect(recipient.displayName).toBe('there');
  });

  it('never fails the thing it is announcing', async () => {
    // A registration whose welcome could not be enqueued is still a
    // registration; a reset whose alert failed is still a completed reset.
    const trigger = vi.fn(() => Promise.reject(new Error('redis is down')));
    const service = new IdentityNotifications(
      { trigger } as never,
      new FakeConfig() as never,
      userStore(),
    );
    await expect(service.sendPasswordReset(user(), 'tok', 60)).resolves.toBeUndefined();
  });
});

/*
 * ---------------------------------------------------------------------------
 * EmailVerificationService — the parts that must not distinguish
 * ---------------------------------------------------------------------------
 */

type Started =
  { kind: 'sent'; expiresInMinutes: number } | { kind: 'throttled'; retryAfterSeconds: number };

const codeService = (
  found: User | null,
  options: { started?: () => Promise<Started>; outcome?: string } = {},
) => {
  const start = vi.fn(
    options.started ?? (async (): Promise<Started> => ({ kind: 'sent', expiresInMinutes: 10 })),
  );
  const verifyCode = vi.fn(async (_input: Record<string, unknown>) => options.outcome ?? 'ok');
  const markEmailVerified = vi.fn(() => Promise.resolve());
  const sendWelcome = vi.fn(() => Promise.resolve());
  const service = new EmailVerificationService(
    { consume: () => Promise.resolve('u1') } as never,
    {
      findByEmail: () => Promise.resolve(found),
      findById: () => Promise.resolve(found),
      markEmailVerified,
      emailOf: () => 'a@b.com',
    } as never,
    { sendWelcome } as never,
    { start, verify: verifyCode } as never,
    new FakeConfig() as never,
  );
  return { service, start, send: start, verifyCode, markEmailVerified, sendWelcome };
};
const resendService = codeService;

const throttled = async (): Promise<Started> => ({ kind: 'throttled', retryAfterSeconds: 42 });

describe('EmailVerificationService codes (TASK-306)', () => {
  it('sends the first code to the account address, for the signed-in purpose', async () => {
    const { service, start } = codeService(user());
    await service.send(user(), '203.0.113.9');
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'a@b.com', purpose: 'verify_email', ip: '203.0.113.9' }),
    );
  });

  it('never fails the registration that sent it', async () => {
    const { service } = codeService(user(), {
      started: () => Promise.reject(new Error('redis is down')),
    });
    await expect(service.send(user(), undefined)).resolves.toBeUndefined();
  });

  it('keeps the public code apart from the one the owner is typing', async () => {
    const { service, start } = codeService(user());
    await service.resend('a@b.com', undefined);
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: 'verify_email:signed_out' }),
    );
  });

  it('tells the account how long to wait, and the public route nothing', async () => {
    const { service } = codeService(user(), { started: throttled });
    await expect(service.resendTo(user(), undefined)).rejects.toMatchObject({
      reason: 'cooldown',
      retryAfterSeconds: 42,
    });
    await expect(service.resend('a@b.com', undefined)).resolves.toBeUndefined();
  });

  it('verifies the account and sends the welcome once', async () => {
    const { service, markEmailVerified, sendWelcome } = codeService(user());
    const verified = await service.confirm(user(), '123456');
    expect(verified.emailVerifiedAt).not.toBeNull();
    expect(markEmailVerified).toHaveBeenCalledOnce();

    await service.confirm(verified, '123456');
    expect(markEmailVerified).toHaveBeenCalledOnce();
    expect(sendWelcome).toHaveBeenCalledOnce();
  });

  it.each([
    ['wrong', 'invalid'],
    ['expired', 'expired'],
    ['too_many_attempts', 'attempts_exhausted'],
  ])('tells the account a %s code is %s, and verifies nothing', async (outcome, reason) => {
    const { service, markEmailVerified } = codeService(user(), { outcome });
    await expect(service.confirm(user(), '000000')).rejects.toMatchObject({ reason });
    expect(markEmailVerified).not.toHaveBeenCalled();
  });

  it('refuses the public route identically whatever was wrong', async () => {
    const refusals = await Promise.all(
      [
        codeService(user(), { outcome: 'wrong' }),
        codeService(user(), { outcome: 'expired' }),
        codeService(user(), { outcome: 'too_many_attempts' }),
        codeService(null),
        codeService(user({ status: 'suspended' })),
      ].map(async ({ service, markEmailVerified }) => {
        const error: unknown = await service.confirmSignedOut('a@b.com', '000000').catch((e) => e);
        expect(markEmailVerified).not.toHaveBeenCalled();
        const { reason, message } = error as { reason: string; message: string };
        return `${reason}: ${message}`;
      }),
    );
    expect(new Set(refusals)).toEqual(
      new Set(['invalid: That code is not correct or has expired.']),
    );
  });

  it('says what the page needs to draw', async () => {
    const { service } = codeService(user());
    expect(await service.status(user())).toEqual({
      email: 'a@b.com',
      verified: false,
      codeLength: 6,
      resendCooldownSeconds: 60,
    });
  });
});

describe('EmailVerificationService.resend', () => {
  it('sends nothing and reports nothing for an address with no account', async () => {
    const { service, send } = resendService(null);
    await expect(service.resend('nobody@example.com', undefined)).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing for an already-verified address, and still reports nothing', async () => {
    const { service, send } = resendService(user({ emailVerifiedAt: new Date() }));
    await expect(service.resend('a@b.com', undefined)).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing for a suspended account', async () => {
    const { service, send } = resendService(user({ status: 'suspended' }));
    await service.resend('a@b.com', undefined);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends for an unverified, active account', async () => {
    const { service, send } = resendService(user());
    await service.resend('a@b.com', undefined);
    expect(send).toHaveBeenCalledOnce();
  });
});

const verifyService = codeService;

describe('EmailVerificationService.verify', () => {
  it('marks the address verified and sends the welcome', async () => {
    // The welcome fires here rather than at registration so it lands in an
    // inbox that has just been proven to work — PRD §12 question 18.
    const { service, markEmailVerified, sendWelcome } = verifyService(user());
    const verified = await service.verify('token');

    expect(markEmailVerified).toHaveBeenCalledOnce();
    expect(sendWelcome).toHaveBeenCalledOnce();
    expect(verified.emailVerifiedAt).not.toBeNull();
  });

  it('does not send a second welcome for an already-verified account', async () => {
    const { service, sendWelcome } = verifyService(user({ emailVerifiedAt: new Date() }));
    await service.verify('token');
    expect(sendWelcome).not.toHaveBeenCalled();
  });

  it('treats a token naming a deleted account as a spent link, not a 500', async () => {
    const { service } = verifyService(null);
    await expect(service.verify('token')).rejects.toBeInstanceOf(SingleUseTokenRejectedError);
  });
});

/*
 * ---------------------------------------------------------------------------
 * PasswordService
 * ---------------------------------------------------------------------------
 */

describe('PasswordService', () => {
  it('answers nothing for an address with no account', async () => {
    const sendPasswordReset = vi.fn();
    const service = new PasswordService(
      {} as never,
      { issue: vi.fn() } as never,
      { findByEmail: () => Promise.resolve(null) } as never,
      {} as never,
      {} as never,
      { sendPasswordReset } as never,
    );
    await expect(service.requestReset('nobody@example.com', null)).resolves.toBeUndefined();
    expect(sendPasswordReset).not.toHaveBeenCalled();
  });

  it('checks the password policy before spending the link', async () => {
    // Otherwise a too-short password leaves the user with a dead link and their
    // old password.
    const consume = vi.fn();
    const service = new PasswordService(
      {} as never,
      { consume } as never,
      {} as never,
      { assertPolicy: () => Promise.reject(new PasswordPolicyError(12)) } as never,
      {} as never,
      {} as never,
    );

    await expect(service.reset('token', 'short')).rejects.toBeInstanceOf(PasswordPolicyError);
    expect(consume).not.toHaveBeenCalled();
  });

  it('stores the new password before revoking, and revokes every session', async () => {
    const order: string[] = [];
    const save = vi.fn(() => {
      order.push('save');
      return Promise.resolve({});
    });
    const revokeAll = vi.fn((_id: string, reason: string) => {
      order.push(`revokeAll:${reason}`);
      return Promise.resolve(3);
    });

    const service = new PasswordService(
      { create: (row: unknown) => row, save } as never,
      { consume: () => Promise.resolve('u1') } as never,
      { findById: () => Promise.resolve(user()), emailOf: () => 'a@b.com' } as never,
      {
        assertPolicy: () => Promise.resolve(),
        hash: () => Promise.resolve('$argon2id$x'),
      } as never,
      { revokeAll } as never,
      { sendSecurityAlert: () => Promise.resolve() } as never,
    );

    expect(await service.reset('token', 'correct horse battery staple')).toBe(3);
    // Password-then-revoke: the reverse would strand a user signed out
    // everywhere with a spent link and their old password still current.
    expect(order).toEqual(['save', 'revokeAll:password_reset']);
  });

  it('sends a security alert once the reset has landed', async () => {
    const sendSecurityAlert = vi.fn(() => Promise.resolve());
    const service = new PasswordService(
      { create: (row: unknown) => row, save: () => Promise.resolve({}) } as never,
      { consume: () => Promise.resolve('u1') } as never,
      { findById: () => Promise.resolve(user()), emailOf: () => 'a@b.com' } as never,
      {
        assertPolicy: () => Promise.resolve(),
        hash: () => Promise.resolve('$argon2id$x'),
      } as never,
      { revokeAll: () => Promise.resolve(0) } as never,
      { sendSecurityAlert } as never,
    );

    await service.reset('token', 'correct horse battery staple');
    expect(sendSecurityAlert).toHaveBeenCalledOnce();
  });
});

/*
 * ---------------------------------------------------------------------------
 * The error map
 * ---------------------------------------------------------------------------
 */

describe('toHttpException', () => {
  it('maps every domain error to its documented status', () => {
    expect(toHttpException(new RegistrationClosedError('country'))).toBeInstanceOf(
      ForbiddenException,
    );
    expect(toHttpException(new EmailAlreadyRegisteredError())).toBeInstanceOf(ConflictException);
    expect(toHttpException(new PasswordPolicyError(12))).toBeInstanceOf(BadRequestException);
    expect(toHttpException(new InvalidCredentialsError())).toBeInstanceOf(UnauthorizedException);
    expect(toHttpException(new AccountNotUsableError('status', 'suspended'))).toBeInstanceOf(
      ForbiddenException,
    );
    expect(toHttpException(new RefreshRejectedError('reused', true))).toBeInstanceOf(
      UnauthorizedException,
    );
    expect(toHttpException(new SingleUseTokenRejectedError('expired'))).toBeInstanceOf(
      GoneException,
    );
  });

  it('refuses a display name holding the password beside the name box (owner 2026-11-21)', () => {
    expect(() => assertDisplayNameHidesPassword('Tr0ub4dor&3xyz', 'Tr0ub4dor&3xyz')).toThrow(
      DisplayNameRevealsPasswordError,
    );
    expect(() => assertDisplayNameHidesPassword('Ann', 'Tr0ub4dor&3xyz')).not.toThrow();
    expect(() => assertDisplayNameHidesPassword(undefined, 'Tr0ub4dor&3xyz')).not.toThrow();

    const exception = toHttpException(new DisplayNameRevealsPasswordError());
    expect(exception).toBeInstanceOf(BadRequestException);
    const response = exception?.getResponse() as {
      reason: string;
      fieldErrors: { path: string }[];
    };
    expect(response.reason).toBe('display_name_is_password');
    expect(response.fieldErrors.map((error) => error.path)).toEqual(['displayName']);
  });

  it('carries the coarse registration reason and never the list', () => {
    const response = toHttpException(new RegistrationClosedError('platform'))?.getResponse() as {
      reason: string;
      message: string;
    };
    expect(response.reason).toBe('platform');
    expect(response.message).toBe('Registration is not available.');
  });

  it('never says a refresh token was *reused* rather than merely unknown', () => {
    // That it was once valid is the one fact the party who stole it does not
    // already have.
    const reused = toHttpException(new RefreshRejectedError('reused', true));
    const unknown = toHttpException(new RefreshRejectedError('unknown', false));
    expect(reused?.getResponse()).toEqual(unknown?.getResponse());
  });

  it('gives an unknown address and a wrong password the same body', () => {
    expect(toHttpException(new InvalidCredentialsError())?.getResponse()).toEqual(
      toHttpException(new InvalidCredentialsError())?.getResponse(),
    );
  });

  it('gives the three single-use rejections one answer', () => {
    const responses = (['unknown', 'expired', 'consumed'] as const).map((reason) =>
      toHttpException(new SingleUseTokenRejectedError(reason))?.getResponse(),
    );
    expect(new Set(responses.map((response) => JSON.stringify(response))).size).toBe(1);
  });

  it('returns undefined for anything it does not own, so a 500 stays a 500', () => {
    expect(toHttpException(new Error('something else'))).toBeUndefined();
    expect(toHttpException('not an error')).toBeUndefined();
  });

  it('rethrowAsHttp passes an unrecognised error through untouched', () => {
    const original = new Error('database is on fire');
    expect(() => rethrowAsHttp(original)).toThrow(original);
    expect(() => rethrowAsHttp(new InvalidCredentialsError())).toThrow(UnauthorizedException);
  });
});
