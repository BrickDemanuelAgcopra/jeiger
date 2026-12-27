/**
 * The P12 controllers (`AUTH-4`, `AUTH-6`, `AUTH-8`).
 *
 * Thin by design — the rules are in the services — so what is asserted here is
 * the part a controller can get wrong on its own:
 *
 *  - **whose account it acts on.** Every `/me/*` handler is scoped by
 *    `principal.id`, and a handler that took an id from the body would be one
 *    missing check away from acting on somebody else's account.
 *  - **which domain failure becomes which status.** A client branches on it, so
 *    the mapping is a contract.
 *  - **what leaves the process.** A response that carried a download token, an
 *    object key or a credential id would undo the care taken storing them.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { OtpRejectedError } from '../../../src/modules/identity/identity.types.js';
import { toHttpException } from '../../../src/modules/identity/auth-error.mapper.js';
import { AdminDataRequestsController } from '../../../src/modules/identity/account/admin-data-requests.controller.js';
import {
  toAdminDataRequest,
  toDataRequest,
} from '../../../src/modules/identity/account/data-request.mapper.js';
import { MeAccountController } from '../../../src/modules/identity/account/me-account.controller.js';
import { MeActivityController } from '../../../src/modules/identity/activity/me-activity.controller.js';
import { MeMfaController } from '../../../src/modules/identity/mfa/me-mfa.controller.js';
import { MfaController } from '../../../src/modules/identity/mfa/mfa.controller.js';
import type { DataRequest } from '../../../src/modules/identity/entities/data-request.entity.js';
import {
  AccountLifecycleError,
  DataRequestRejectedError,
  MfaRejectedError,
  type Principal,
} from '../../../src/modules/identity/identity.types.js';

const USER = '11111111-2222-4333-8444-555555555555';
const REQUEST = '77777777-2222-4333-8444-555555555555';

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

const STATUS = {
  email: 'a@b.com',
  verified: false,
  codeLength: 6,
  resendCooldownSeconds: 60,
};
const httpRequest = { ip: '203.0.113.7', headers: { 'user-agent': 'vitest' } };

const row = (overrides: Partial<DataRequest> = {}): DataRequest =>
  ({
    id: REQUEST,
    userId: USER,
    kind: 'export',
    status: 'ready',
    requestedAt: new Date('2026-09-07T10:00:00.000Z'),
    completedAt: null,
    downloadExpiresAt: new Date('2026-09-10T10:00:00.000Z'),
    sizeBytes: '2048',
    note: null,
    handledBy: null,
    // Present on the row and never in a response.
    objectKey: 'users/x/exports/y.json',
    downloadTokenHash: 'f'.repeat(64),
    subjectIndex: 'a'.repeat(64),
    subjectEncrypted: Buffer.from('ciphertext'),
    requestedIpHash: 'b'.repeat(64),
    ...overrides,
  }) as DataRequest;

/* --------------------------------------------------------------- the mapper */

describe('the data-request mappers', () => {
  it('never render the object key, the token digest or the claimed identifier', () => {
    const subject = JSON.stringify(toDataRequest(row()));
    const operator = JSON.stringify(toAdminDataRequest(row()));

    for (const secret of ['users/x/exports', 'f'.repeat(64), 'a'.repeat(64), 'ciphertext']) {
      expect(subject).not.toContain(secret);
      expect(operator).not.toContain(secret);
    }
  });

  it('parses the bigint size, so the field is a number on the wire', () => {
    // `pg` hands a `bigint` back as a string because a JavaScript number cannot
    // hold every one; parsing it once here is what stops a string reaching a
    // numeric field.
    expect(toDataRequest(row()).sizeBytes).toBe(2048);
    expect(toDataRequest(row({ sizeBytes: null })).sizeBytes).toBeNull();
  });

  it('adds only the three columns the operator’s console needs', () => {
    expect(toAdminDataRequest(row({ note: 'closed', handledBy: USER }))).toMatchObject({
      userId: USER,
      note: 'closed',
      handledBy: USER,
    });
  });
});

/* ------------------------------------------------------------ /me/account/* */

describe('MeAccountController', () => {
  const build = (overrides: Record<string, unknown> = {}) => {
    const services = {
      deletion: {
        requestDeletion: vi.fn(async () => ({
          deletedAt: '2026-09-07T10:00:00.000Z',
          restoreUntil: '2026-10-05T10:00:00.000Z',
          sessionsRevoked: 2,
        })),
        requestImmediateErasure: vi.fn(async () => ({ requestId: REQUEST })),
      },
      requests: {
        requestExport: vi.fn(async () => row({ status: 'pending' })),
        listFor: vi.fn(async () => [row()]),
        redeemDownload: vi.fn(async () => ({
          url: 'https://s3.example/signed',
          expiresAt: new Date('2026-09-10T10:00:00.000Z'),
        })),
      },
      users: { findById: vi.fn(async () => ({ id: USER, country: 'CA' })) },
      emailChange: {
        request: vi.fn(async () => ({ expiresAt: '2026-09-12T10:00:00.000Z' })),
      },
      verification: {
        resendTo: vi.fn(async () => undefined),
        confirm: vi.fn(async (user: unknown, _code: string) => user),
        status: vi.fn(async () => STATUS),
      },
      ...overrides,
    };

    return {
      controller: new MeAccountController(
        services.deletion as never,
        services.requests as never,
        services.emailChange as never,
        services.users as never,
        services.verification as never,
      ),
      services,
    };
  };

  it('sends a new verification code to the caller’s own account, without asking for the address', async () => {
    const { controller, services } = build();
    const response = await controller.resendVerification(httpRequest, principal);

    expect(services.users.findById).toHaveBeenCalledWith(USER);
    expect(services.verification.resendTo).toHaveBeenCalledWith(
      expect.objectContaining({ id: USER }),
      httpRequest.ip,
    );
    expect(response).toEqual({ accepted: true });
  });

  it('answers a code asked for too soon with a 429 that says how long to wait', async () => {
    const { controller } = build({
      verification: {
        resendTo: vi.fn(() => Promise.reject(new OtpRejectedError('cooldown', 'Wait.', 42))),
      },
    });
    const error = await controller.resendVerification(httpRequest, principal).catch((e) => e);
    expect(error.getStatus()).toBe(429);
    expect(error.getResponse()).toMatchObject({ reason: 'cooldown', retryAfterSeconds: 42 });
  });

  it('confirms the caller’s own address with the code, and reports where it stands', async () => {
    const { controller, services } = build();
    expect(await controller.confirmVerification(principal, { code: '123456' })).toEqual(STATUS);
    expect(services.verification.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ id: USER }),
      '123456',
    );
    expect(await controller.verificationStatus(principal)).toEqual(STATUS);
  });

  it('refuses a wrong code with its reason', async () => {
    const { controller } = build({
      verification: {
        confirm: vi.fn(() => Promise.reject(new OtpRejectedError('invalid', 'No.'))),
      },
    });
    const error = await controller
      .confirmVerification(principal, { code: '000000' })
      .catch((e) => e);
    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({ reason: 'invalid' });
  });

  it('deletes the caller’s own account and nothing else', async () => {
    const { controller, services } = build();
    const response = await controller.remove(httpRequest, principal, {
      password: 'p',
      reason: 'done',
    } as never);

    expect(services.users.findById).toHaveBeenCalledWith(USER);
    expect(response.restoreUntil).toBe('2026-10-05T10:00:00.000Z');
  });

  it('asks for an export against the caller’s own country', async () => {
    const { controller, services } = build();
    const response = await controller.requestExport(httpRequest, principal);

    expect(services.requests.requestExport).toHaveBeenCalledWith(USER, 'CA', expect.anything());
    expect(response.id).toBe(REQUEST);
    expect(response).not.toHaveProperty('objectKey');
  });

  it('scopes the download to the caller, and answers a short-lived URL', async () => {
    const { controller, services } = build();
    const grant = await controller.download(USER, { id: REQUEST, token: 't'.repeat(43) } as never);

    expect(services.requests.redeemDownload).toHaveBeenCalledWith(USER, REQUEST, 't'.repeat(43));
    expect(grant.url).toBe('https://s3.example/signed');
  });

  it('lists only the caller’s requests', async () => {
    const { controller, services } = build();
    const list = await controller.listRequests(USER);

    expect(services.requests.listFor).toHaveBeenCalledWith(USER);
    expect(list.requests).toHaveLength(1);
  });

  it('maps every lifecycle failure to its documented status', async () => {
    const cases: [Error, new (...args: never[]) => HttpException][] = [
      [new AccountLifecycleError('already_deleted', 'x'), ConflictException],
      [new AccountLifecycleError('not_deleted', 'x'), ConflictException],
      [new AccountLifecycleError('window_expired', 'x'), GoneException],
      [new DataRequestRejectedError('not_found', 'x'), NotFoundException],
      [new DataRequestRejectedError('not_ready', 'x'), ConflictException],
      [new DataRequestRejectedError('expired', 'x'), GoneException],
    ];

    for (const [error, expected] of cases) {
      expect(toHttpException(error), error.message).toBeInstanceOf(expected);
    }

    // A cooldown is "come back later", which is a 429 carrying how long.
    const throttled = toHttpException(new DataRequestRejectedError('cooldown', 'x', 3_600));
    expect(throttled?.getStatus()).toBe(429);
    expect(throttled?.getResponse()).toMatchObject({ retryAfterSeconds: 3_600 });
  });
});

/* ----------------------------------------------------------- /me/activity */

describe('MeActivityController', () => {
  it('reads the caller’s own history and takes no user parameter', async () => {
    const page = vi.fn(async () => ({ items: [], nextCursor: null, hasMore: false }));
    const controller = new MeActivityController({ page } as never);

    await controller.list(USER, { limit: 5, cursor: 'abc' } as never);
    expect(page).toHaveBeenCalledWith(USER, 5, 'abc');

    // The support console's view of somebody else's history is P13's, behind
    // `@AdminOnly()`; a parameter here would be one missing check away from an
    // open endpoint.
    await controller.list(USER, {} as never);
    expect(page).toHaveBeenLastCalledWith(USER, 20, undefined);
  });
});

/* ---------------------------------------------------------------- /me/mfa/* */

describe('MeMfaController', () => {
  const build = (overrides: Record<string, unknown> = {}) => {
    const mfa = {
      status: vi.fn(async () => ({ totpEnabled: false, passkeys: [] })),
      beginTotp: vi.fn(async () => ({
        secret: 'A'.repeat(32),
        otpauthUri: 'otpauth://totp/JEIGER:someone',
        label: 'someone',
        issuer: 'JEIGER',
        digits: 6,
        period: 30,
        expiresAt: new Date('2026-09-07T10:15:00.000Z'),
      })),
      confirmTotp: vi.fn(async () => ({ recoveryCodes: ['CODE'] })),
      removeTotp: vi.fn(async () => {}),
      regenerateRecoveryCodes: vi.fn(async () => ['CODE']),
      passkeyRegistrationOptions: vi.fn(async () => ({
        challengeId: 'c',
        expiresAt: new Date(),
        options: {},
      })),
      registerPasskey: vi.fn(async () => ({ passkeyId: 'p', recoveryCodes: null })),
      removePasskey: vi.fn(async () => {}),
      ...overrides,
    };
    const activity = { record: vi.fn(async (_entry: { action: string }) => {}) };

    return {
      controller: new MeMfaController(
        mfa as never,
        { findById: async () => ({ id: USER, country: null }) } as never,
        activity as never,
      ),
      mfa,
      activity,
    };
  };

  it('returns the TOTP secret once, with its expiry as an instant', async () => {
    const { controller } = build();
    const enrolment = await controller.beginTotp(principal);
    expect(enrolment.secret).toHaveLength(32);
    expect(enrolment.expiresAt).toBe('2026-09-07T10:15:00.000Z');
  });

  it('records an AUTH-8 line for every change to a factor', async () => {
    const { controller, activity } = build();

    await controller.confirmTotp(httpRequest, principal, { code: '123456' } as never);
    await controller.removeTotp(httpRequest, principal, { code: '123456' } as never);
    await controller.registerPasskey(httpRequest, principal, {
      challengeId: 'c',
      id: 'i',
      rawId: 'i',
      response: {},
      clientExtensionResults: {},
      type: 'public-key',
    } as never);
    await controller.removePasskey(httpRequest, principal, { id: 'p' } as never);
    await controller.regenerateRecoveryCodes(httpRequest, principal);

    expect(activity.record.mock.calls.map((call) => call[0].action)).toEqual([
      'mfa_enabled',
      'mfa_disabled',
      'passkey_added',
      'passkey_removed',
      'recovery_codes_regenerated',
    ]);
  });

  it('acts on the caller’s own account for every route', async () => {
    const { controller, mfa } = build();
    await controller.removePasskey(httpRequest, principal, { id: 'p' } as never);
    expect(mfa.removePasskey).toHaveBeenCalledWith({ id: USER, country: null }, 'p');
  });

  it('maps the MFA refusals to their documented statuses', () => {
    // Split by *kind* of failure rather than by reason: a challenge that did not
    // verify is a 401, a capability switched off is a 403, a conflict with the
    // account's enrolment is a 409.
    expect(toHttpException(new MfaRejectedError('invalid', 'x'))).toBeInstanceOf(
      UnauthorizedException,
    );
    expect(toHttpException(new MfaRejectedError('challenge_unknown', 'x'))).toBeInstanceOf(
      UnauthorizedException,
    );
    expect(toHttpException(new MfaRejectedError('unavailable', 'x'))).toBeInstanceOf(
      ForbiddenException,
    );
    for (const reason of ['not_enrolled', 'already_enrolled', 'last_factor'] as const) {
      expect(toHttpException(new MfaRejectedError(reason, 'x')), reason).toBeInstanceOf(
        ConflictException,
      );
    }
    // And the reason reaches the caller, unlike a refresh token's.
    expect(toHttpException(new MfaRejectedError('last_factor', 'x'))?.getResponse()).toMatchObject({
      reason: 'last_factor',
    });
  });
});

/* --------------------------------------------------------------- /auth/mfa/* */

describe('MfaController', () => {
  const build = (overrides: Record<string, unknown> = {}) => {
    const services = {
      mfa: {
        verifyCode: vi.fn(async () => ({ userId: USER })),
        verifyPasskey: vi.fn(async () => ({ userId: USER })),
        passkeyOptionsForChallenge: vi.fn(async () => ({
          challengeId: 'c',
          expiresAt: new Date('2026-09-07T10:05:00.000Z'),
          options: { challenge: 'x' },
        })),
        passkeysEnabled: vi.fn(async () => true),
      },
      passkeys: {
        authenticationOptions: vi.fn(async () => ({
          challengeId: 'c',
          expiresAt: new Date('2026-09-07T10:05:00.000Z'),
          options: { challenge: 'x' },
        })),
        verifyAssertion: vi.fn(async () => ({ userId: USER })),
      },
      authentication: {
        completeMfa: vi.fn(async () => ({ user: {}, tokens: {} })),
        openSessionFor: vi.fn(async () => ({ user: {}, tokens: {} })),
      },
      users: { findById: vi.fn(async () => ({ id: USER, country: null, status: 'active' })) },
      ...overrides,
    };

    return {
      controller: new MfaController(
        services.mfa as never,
        services.passkeys as never,
        services.authentication as never,
        services.users as never,
      ),
      services,
    };
  };

  it('turns a proved factor into a session through the one session path', async () => {
    const { controller, services } = build();
    await controller.verify({ mfaToken: 't', method: 'totp', code: '123456' } as never);

    // `completeMfa` re-reads the account, re-runs every state check and records
    // the `AUTH-8` line; a handler that opened a session itself would skip all
    // three.
    expect(services.authentication.completeMfa).toHaveBeenCalledWith({ userId: USER });
  });

  it('names no credentials in the passwordless options', async () => {
    const { controller, services } = build();
    const options = await controller.passkeyLoginOptions(httpRequest);

    expect(services.passkeys.authenticationOptions).toHaveBeenCalledWith(null, null);
    expect(options.challengeId).toBe('c');
  });

  it('signs in with a passkey alone, through the same session path', async () => {
    const { controller, services } = build();
    await controller.passkeyLogin(httpRequest, {
      challengeId: 'c',
      id: 'i',
      rawId: 'i',
      response: {},
      clientExtensionResults: {},
      type: 'public-key',
    } as never);

    expect(services.authentication.openSessionFor).toHaveBeenCalledWith(
      { id: USER, country: null, status: 'active' },
      expect.anything(),
    );
  });

  it('answers one 401 for every way an assertion can fail', async () => {
    const { controller, services } = build();
    const { PasskeyVerificationError } =
      await import('../../../src/modules/identity/mfa/passkey.service.js');
    services.passkeys.verifyAssertion.mockRejectedValueOnce(
      new PasskeyVerificationError('unknown_credential'),
    );

    // Telling "no such credential" apart from "bad signature" would let a caller
    // enumerate registered credential ids, which are stable cross-site
    // identifiers.
    await expect(
      controller.passkeyLogin(httpRequest, {
        challengeId: 'c',
        id: 'i',
        rawId: 'i',
        response: {},
        clientExtensionResults: {},
        type: 'public-key',
      } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses a passkey sign-in for a brand that has them switched off', async () => {
    const { controller, services } = build();
    services.mfa.passkeysEnabled.mockResolvedValueOnce(false);

    await expect(
      controller.passkeyLogin(httpRequest, {
        challengeId: 'c',
        id: 'i',
        rawId: 'i',
        response: {},
        clientExtensionResults: {},
        type: 'public-key',
      } as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('hands the options document to the client unmodified', async () => {
    const { controller } = build();
    const options = await controller.passkeyOptionsForChallenge({ mfaToken: 't' } as never);
    // Passed straight to `navigator.credentials`; a field stripped here is a
    // browser call that fails for a reason nobody can see.
    expect(options.options).toEqual({ challenge: 'x' });
  });

  it('does not answer a bad request as a server error', () => {
    // Sanity on the mapper's fall-through: an error this module does not own is
    // left alone, so the global filter turns it into a 500 — which is the right
    // answer for something nobody anticipated.
    expect(toHttpException(new Error('something else'))).toBeUndefined();
    expect(toHttpException(new BadRequestException('x'))).toBeUndefined();
  });
});

/* -------------------------------------------------------- /admin/data-requests */

describe('AdminDataRequestsController', () => {
  const build = () => {
    const rows = [row(), row({ id: 'second', requestedAt: new Date('2026-09-06T10:00:00.000Z') })];
    const builder = {
      where: vi.fn(() => builder),
      andWhere: vi.fn(() => builder),
      orderBy: vi.fn(() => builder),
      addOrderBy: vi.fn(() => builder),
      take: vi.fn(() => builder),
      getMany: vi.fn(async () => rows),
    };
    const repository = {
      createQueryBuilder: vi.fn(() => builder),
      findOne: vi.fn(async () => row({ status: 'pending' })),
      update: vi.fn(async () => ({ affected: 1 })),
    };
    const record = vi.fn(async (_entry: unknown) => {});
    const dataSource = {
      transaction: async (work: (manager: unknown) => Promise<unknown>) =>
        work({ getRepository: () => repository }),
    };

    return {
      controller: new AdminDataRequestsController(
        repository as never,
        dataSource as never,
        { forEmail: () => 'e'.repeat(64), forPhone: () => 'p'.repeat(64) } as never,
        { record } as never,
      ),
      repository,
      builder,
      record,
    };
  };

  it('searches by blind index, so the queue itself never renders an address', async () => {
    const { controller, builder } = build();
    await controller.list({ identifier: 'someone@example.com' } as never);

    // The operator who already knows the address can find the request; one
    // browsing the queue cannot read addresses out of it in bulk.
    expect(builder.where).toHaveBeenCalledWith(
      expect.objectContaining({ subjectIndex: 'e'.repeat(64) }),
    );

    const phone = build();
    await phone.controller.list({ identifier: '+14155550123' } as never);
    expect(phone.builder.where).toHaveBeenCalledWith(
      expect.objectContaining({ subjectIndex: 'p'.repeat(64) }),
    );
  });

  it('asks for one row more than the page, to answer "is there more"', async () => {
    const { controller, builder } = build();
    const page = await controller.list({ limit: 1 } as never);

    // One extra row rather than a second `COUNT` over a growing table.
    expect(builder.take).toHaveBeenCalledWith(2);
    expect(page.items).toHaveLength(1);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).not.toBeNull();
  });

  it('writes the audit row in the same transaction as the change', async () => {
    const { controller, repository, record } = build();
    await controller.decide(
      principal,
      { id: REQUEST } as never,
      {
        status: 'rejected',
        note: 'not the account holder',
      } as never,
    );

    expect(repository.update).toHaveBeenCalled();
    // CLAUDE.md: every admin mutation audits *inside its own transaction*, so
    // the two cannot disagree — and disagreement is exactly what an auditor is
    // looking for.
    const audited = record.mock.calls[0]?.[0] as unknown as {
      actorId: string;
      action: string;
      after: { note: string };
    };
    expect(audited.actorId).toBe(USER);
    expect(audited.action).toBe('data_request.decide');
    expect(audited.after.note).toBe('not the account holder');
    // The subject's claimed identifier is never in the audit row: it is read far
    // more often than the request row is.
    expect(JSON.stringify(record.mock.calls[0]?.[0])).not.toContain('ciphertext');
  });

  it('answers 404 for a request that does not exist', async () => {
    const { controller, repository } = build();
    repository.findOne.mockResolvedValueOnce(null as never);

    await expect(
      controller.decide(
        principal,
        { id: REQUEST } as never,
        {
          status: 'completed',
          note: 'done',
        } as never,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
