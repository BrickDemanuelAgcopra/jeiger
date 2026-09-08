/**
 * The support console and impersonation (`AUTH-7`).
 *
 * The P13 acceptance criteria that live here are two: **impersonation without a
 * reason is a 400**, and **every admin mutation writes `admin_audit`**. The
 * first is asserted at three levels — the DTO's own schema, the service's
 * config-driven floor, and the route through a real HTTP server in
 * `admin-routes.e2e.test.ts` — because it is the one thing that makes the
 * feature reviewable at all.
 *
 * The rest is the enforcement state machine, whose interesting property is that
 * every verb states the states it applies *from*, so no combination falls
 * through to a default that quietly does something.
 */

import { describe, expect, it, vi } from 'vitest';
import { validateSync } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import type { EntityManager } from 'typeorm';
import { ADMIN_REASON_MIN_LENGTH } from '@jeiger/contracts';

import type { AuditService } from '../../../src/modules/config/audit.service.js';
import {
  AdminUsersService,
  USER_STATUS_AUDIT_ACTION,
  UserStatusRejectedError,
} from '../../../src/modules/identity/admin/admin-users.service.js';
import {
  IMPERSONATION_AUDIT_ACTIONS,
  ImpersonationRejectedError,
  ImpersonationService,
} from '../../../src/modules/identity/admin/impersonation.service.js';
import {
  ImpersonationStartDto,
  UserStatusChangeDto,
} from '../../../src/modules/identity/dto/admin-users.dto.js';
import type { User } from '../../../src/modules/identity/entities/user.entity.js';

const ADMIN = 'ad000000-0000-4000-8000-00000000000a';
const SUBJECT = '5b000000-0000-4000-8000-00000000000b';

function user(overrides: Partial<User> = {}): User {
  return {
    id: SUBJECT,
    emailEncrypted: null,
    emailIndex: 'idx',
    emailVerifiedAt: new Date('2026-01-01T00:00:00.000Z'),
    phoneEncrypted: null,
    phoneIndex: null,
    phoneVerifiedAt: null,
    status: 'active',
    userType: 'consumer',
    displayName: 'Sam',
    country: 'US',
    locale: 'en',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: null,
    restoreUntil: null,
    ...overrides,
  } as User;
}

/*
 * ---------------------------------------------------------------------------
 * The reason is mandatory — the P13 acceptance criterion, at the DTO
 * ---------------------------------------------------------------------------
 */

/** The validation errors the global `ValidationPipe` would raise for a body. */
const errorsFor = <T extends object>(type: new () => T, body: unknown) =>
  validateSync(plainToInstance(type, body) as object);

describe('the reason a route demands', () => {
  it('rejects an impersonation with no reason at all', () => {
    expect(errorsFor(ImpersonationStartDto, {})).not.toHaveLength(0);
  });

  it('rejects an impersonation whose reason is a token gesture', () => {
    // "test" and "spam" are what an unenforced field fills up with, and an
    // audit row carrying one answers nothing six months later.
    expect(errorsFor(ImpersonationStartDto, { reason: 'test' })).not.toHaveLength(0);
  });

  it('accepts a reason a person would actually write', () => {
    expect(
      errorsFor(ImpersonationStartDto, { reason: 'ticket 4471: cannot see their RSVP list' }),
    ).toHaveLength(0);
  });

  it('applies the same floor to the four enforcement verbs', () => {
    // There is no argument for requiring a reason to impersonate and not to ban.
    expect(errorsFor(UserStatusChangeDto, { action: 'ban', reason: 'spam' })).not.toHaveLength(0);
    expect(
      errorsFor(UserStatusChangeDto, { action: 'ban', reason: 'ticket 4471: harassment' }),
    ).toHaveLength(0);
  });

  it('refuses a verb outside feature map §1’s four', () => {
    expect(
      errorsFor(UserStatusChangeDto, { action: 'delete', reason: 'ticket 4471: harassment' }),
    ).not.toHaveLength(0);
  });

  it('sets its floor from the shared constant', () => {
    expect(ADMIN_REASON_MIN_LENGTH).toBe(10);
  });
});

/*
 * ---------------------------------------------------------------------------
 * AdminUsersService
 * ---------------------------------------------------------------------------
 */

function buildUsers(options: { readonly subject?: User | null } = {}) {
  const subject = options.subject === undefined ? user() : options.subject;
  const updates: unknown[] = [];
  const audits: { record: { action: string; after: unknown }; inTransaction: boolean }[] = [];
  const activity: { userId: string; action: string; detail?: string | null }[] = [];
  const revocations: { userId: string; reason: string }[] = [];

  const manager = {
    update: vi.fn(async (_entity: unknown, _where: unknown, patch: unknown) => {
      updates.push(patch);
      return { affected: 1 };
    }),
  } as unknown as EntityManager;

  const dataSource = {
    transaction: vi.fn(async (runner: (manager: EntityManager) => Promise<unknown>) =>
      runner(manager),
    ),
  };

  const store = {
    findById: vi.fn(async () => subject),
    findByEmail: vi.fn(async () => subject),
    findByPhone: vi.fn(async () => subject),
  };

  const sessions = {
    listActive: vi.fn(async () => [{}, {}]),
    revokeAll: vi.fn(async (userId: string, reason: string) => {
      revocations.push({ userId, reason });
      return 2;
    }),
  };

  const rbac = { assignmentsFor: vi.fn(async () => []) };

  const audit = {
    record: vi.fn(async (record: { action: string; after: unknown }, passed?: EntityManager) => {
      audits.push({ record, inTransaction: passed !== undefined });
    }),
  } as unknown as AuditService;

  const trail = {
    record: vi.fn(async (entry: { userId: string; action: string; detail?: string | null }) => {
      activity.push(entry);
    }),
  };

  const service = new AdminUsersService(
    dataSource as never,
    store as never,
    sessions as never,
    rbac as never,
    audit,
    trail as never,
  );

  return { service, updates, audits, activity, revocations, store, sessions };
}

describe('the support console', () => {
  it('resolves an address through the blind index and a number through the phone index', async () => {
    const { service, store } = buildUsers();

    await service.findByIdentifier('someone@example.com');
    expect(store.findByEmail).toHaveBeenCalledWith('someone@example.com');

    await service.findByIdentifier('+14155550123');
    expect(store.findByPhone).toHaveBeenCalledWith('+14155550123');
  });

  it('never puts an address or a number in the summary', async () => {
    // An operator who already knows one can *search* by it; nobody can browse
    // the user table by one.
    const { service } = buildUsers();
    const summary = await service.summarise(user());

    expect(summary).not.toHaveProperty('email');
    expect(summary).not.toHaveProperty('phone');
    expect(summary.hasEmail).toBe(true);
    expect(summary.hasPhone).toBe(false);
    expect(summary.activeSessions).toBe(2);
  });
});

describe('suspend, ban, unban, reinstate', () => {
  const change = (action: 'suspend' | 'ban' | 'unban' | 'reinstate', subject?: User | null) =>
    buildUsers({ subject });

  it('suspends an active account, revokes its sessions and writes both logs', async () => {
    const { service, updates, audits, activity, revocations } = change('suspend');

    await service.changeStatus({
      actorId: ADMIN,
      userId: SUBJECT,
      action: 'suspend',
      reason: 'ticket 4471: harassment reports',
    });

    expect(updates).toEqual([{ status: 'suspended' }]);
    // A suspension that left a live access token working would be a suspension
    // that did not take effect.
    expect(revocations).toEqual([{ userId: SUBJECT, reason: 'account_status' }]);
    expect(audits[0]).toMatchObject({
      inTransaction: true,
      record: {
        action: USER_STATUS_AUDIT_ACTION,
        after: {
          status: 'suspended',
          action: 'suspend',
          reason: 'ticket 4471: harassment reports',
        },
      },
    });
    expect(activity[0]).toMatchObject({ action: 'account_suspended' });
  });

  it('bans a suspended account without sending it back through active', async () => {
    // An investigation that starts with a suspension and ends with a ban is the
    // ordinary path; forcing it through `active` would put a window in the
    // middle where the account works again.
    const { service, updates } = change('ban', user({ status: 'suspended' }));

    await service.changeStatus({
      actorId: ADMIN,
      userId: SUBJECT,
      action: 'ban',
      reason: 'ticket 4471: repeat offence',
    });
    expect(updates).toEqual([{ status: 'banned' }]);
  });

  it('refuses `unban` on a suspended account and `reinstate` on a banned one', async () => {
    // Both end at `active`, and keeping them apart is what makes an appeal
    // reconstructable from admin_audit a year later.
    const suspended = change('unban', user({ status: 'suspended' }));
    await expect(
      suspended.service.changeStatus({
        actorId: ADMIN,
        userId: SUBJECT,
        action: 'unban',
        reason: 'ticket 4471: appeal upheld',
      }),
    ).rejects.toMatchObject({ reason: 'wrong_state' });

    const banned = change('reinstate', user({ status: 'banned' }));
    await expect(
      banned.service.changeStatus({
        actorId: ADMIN,
        userId: SUBJECT,
        action: 'reinstate',
        reason: 'ticket 4471: appeal upheld',
      }),
    ).rejects.toMatchObject({ reason: 'wrong_state' });
  });

  it('reports a no-op rather than performing one', async () => {
    const { service } = change('suspend', user({ status: 'suspended' }));
    await expect(
      service.changeStatus({
        actorId: ADMIN,
        userId: SUBJECT,
        action: 'suspend',
        reason: 'ticket 4471: harassment reports',
      }),
    ).rejects.toMatchObject({ reason: 'already' });
  });

  it('refuses an account that is being deleted', async () => {
    // `AUTH-6` owns that lifecycle and has its own restore path; suspending
    // would leave a status the erasure job then overwrites.
    const { service } = change('suspend', user({ status: 'deleted', deletedAt: new Date() }));
    await expect(
      service.changeStatus({
        actorId: ADMIN,
        userId: SUBJECT,
        action: 'suspend',
        reason: 'ticket 4471: harassment reports',
      }),
    ).rejects.toMatchObject({ reason: 'deleted' });
  });

  it('refuses an operator acting on their own account', async () => {
    const { service } = change('suspend');
    await expect(
      service.changeStatus({
        actorId: SUBJECT,
        userId: SUBJECT,
        action: 'suspend',
        reason: 'ticket 4471: harassment reports',
      }),
    ).rejects.toBeInstanceOf(UserStatusRejectedError);
  });

  it('answers 404 for an account that does not exist', async () => {
    const { service } = change('suspend', null);
    await expect(
      service.changeStatus({
        actorId: ADMIN,
        userId: SUBJECT,
        action: 'suspend',
        reason: 'ticket 4471: harassment reports',
      }),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('does not revoke sessions when lifting an enforcement', async () => {
    // Nothing to revoke — the account had no live session while it was banned —
    // and a revocation would only sign out a device that has just been let back
    // in.
    const { service, revocations } = change('unban', user({ status: 'banned' }));
    await service.changeStatus({
      actorId: ADMIN,
      userId: SUBJECT,
      action: 'unban',
      reason: 'ticket 4471: appeal upheld',
    });
    expect(revocations).toEqual([]);
  });
});

/*
 * ---------------------------------------------------------------------------
 * ImpersonationService
 * ---------------------------------------------------------------------------
 */

function buildImpersonation(
  options: {
    readonly subject?: User | null;
    readonly subjectRoles?: readonly string[];
    readonly minReason?: number;
  } = {},
) {
  const subject = options.subject === undefined ? user() : options.subject;
  const audits: { action: string; entityId: string; after: unknown; actorId: string | null }[] = [];
  const activity: { userId: string; action: string }[] = [];
  const revoked: { sessionId: string; reason: string }[] = [];

  const users = { findById: vi.fn(async () => subject) };
  const sessions = {
    openImpersonation: vi.fn(async () => ({
      sessionId: '5e551000-0000-4000-8000-00000000000c',
      expiresAt: new Date(Date.now() + 900_000),
    })),
    revokeFamily: vi.fn(async (sessionId: string, reason: string) => {
      revoked.push({ sessionId, reason });
    }),
  };
  const accessTokens = {
    mint: vi.fn(async () => ({ token: 'jwt', expiresAt: new Date(Date.now() + 900_000) })),
  };
  const rbac = { rolesOf: vi.fn(async () => options.subjectRoles ?? []) };
  const config = {
    get: vi.fn(async (key: string) =>
      key === 'security.impersonation_ttl_minutes' ? 15 : (options.minReason ?? 10),
    ),
  };
  const audit = {
    record: vi.fn(
      async (record: {
        action: string;
        entityId: string;
        after: unknown;
        actorId: string | null;
      }) => {
        audits.push(record);
      },
    ),
  } as unknown as AuditService;
  const trail = {
    record: vi.fn(async (entry: { userId: string; action: string }) => {
      activity.push(entry);
    }),
  };

  const service = new ImpersonationService(
    users as never,
    sessions as never,
    accessTokens as never,
    rbac as never,
    config as never,
    audit,
    trail as never,
  );

  return { service, audits, activity, revoked, accessTokens, sessions };
}

const operator = { id: ADMIN, impersonatedBy: null };

describe('starting an impersonation', () => {
  const reason = 'ticket 4471: cannot see their RSVP list';

  it('issues a short-lived token with the banner claim and no refresh token', async () => {
    const { service, accessTokens } = buildImpersonation();
    const session = await service.start({ operator, subjectId: SUBJECT, reason });

    expect(session.banner).toMatchObject({
      impersonating: true,
      actorId: ADMIN,
      subjectId: SUBJECT,
    });
    expect(session.tokens).not.toHaveProperty('refreshToken');
    expect(accessTokens.mint).toHaveBeenCalledWith(
      expect.objectContaining({ impersonatedBy: ADMIN, ttlMinutesOverride: 15 }),
    );
  });

  it('writes the opening audit row before it mints anything', async () => {
    // A start that failed halfway must not leave a live impersonation nobody
    // recorded; the extra row when minting then fails says an operator tried,
    // which is true.
    const { service, audits, accessTokens } = buildImpersonation();
    accessTokens.mint.mockRejectedValueOnce(new Error('no signing key'));

    await expect(service.start({ operator, subjectId: SUBJECT, reason })).rejects.toThrow();
    expect(audits).toEqual([
      expect.objectContaining({
        actorId: ADMIN,
        action: IMPERSONATION_AUDIT_ACTIONS.start,
        entityId: SUBJECT,
        after: { reason, ttlMinutes: 15 },
      }),
    ]);
  });

  it('refuses an account holding an internal role', async () => {
    // Without this, "support impersonates a Super Admin" is a two-step
    // escalation from the weakest internal role to the strongest.
    const { service } = buildImpersonation({ subjectRoles: ['super_admin'] });
    await expect(service.start({ operator, subjectId: SUBJECT, reason })).rejects.toMatchObject({
      reason: 'internal_role',
    });
  });

  it('refuses an operator impersonating themselves', async () => {
    const { service } = buildImpersonation();
    await expect(service.start({ operator, subjectId: ADMIN, reason })).rejects.toMatchObject({
      reason: 'self',
    });
  });

  it('refuses chaining from an impersonated session', async () => {
    const { service } = buildImpersonation();
    await expect(
      service.start({
        operator: { id: ADMIN, impersonatedBy: 'someone-else' },
        subjectId: SUBJECT,
        reason,
      }),
    ).rejects.toMatchObject({ reason: 'already_impersonating' });
  });

  it('refuses a banned or deleted account', async () => {
    const banned = buildImpersonation({ subject: user({ status: 'banned' }) });
    await expect(
      banned.service.start({ operator, subjectId: SUBJECT, reason }),
    ).rejects.toMatchObject({ reason: 'not_active' });

    const deleted = buildImpersonation({ subject: user({ deletedAt: new Date() }) });
    await expect(
      deleted.service.start({ operator, subjectId: SUBJECT, reason }),
    ).rejects.toMatchObject({ reason: 'not_active' });
  });

  it('refuses a reason shorter than the configured floor', async () => {
    // The DTO enforces the schema floor; a brand may raise it, and the row may
    // only ever tighten the control.
    const { service } = buildImpersonation({ minReason: 40 });
    await expect(service.start({ operator, subjectId: SUBJECT, reason })).rejects.toMatchObject({
      reason: 'reason_too_short',
    });
  });

  it('records the visit in the subject’s own trail, with the reason and no operator', async () => {
    // Naming a member of staff in a user's data export is not something this
    // log does; `admin_audit` holds that.
    const { service, activity } = buildImpersonation();
    await service.start({ operator, subjectId: SUBJECT, reason });

    expect(activity[0]).toMatchObject({ userId: SUBJECT, action: 'impersonation_started' });
    expect(JSON.stringify(activity)).not.toContain(ADMIN);
  });
});

describe('stopping an impersonation', () => {
  it('revokes the session and writes the closing audit row against the operator', async () => {
    const { service, audits, revoked, activity } = buildImpersonation();

    await service.stop({ id: SUBJECT, sessionId: 'sess-1', impersonatedBy: ADMIN });

    expect(revoked).toEqual([{ sessionId: 'sess-1', reason: 'impersonation_ended' }]);
    expect(audits[0]).toMatchObject({
      actorId: ADMIN,
      action: IMPERSONATION_AUDIT_ACTIONS.stop,
      entityId: SUBJECT,
    });
    expect(activity[0]).toMatchObject({ action: 'impersonation_ended' });
  });

  it('refuses a session that is not an impersonation', async () => {
    const { service } = buildImpersonation();
    await expect(
      service.stop({ id: SUBJECT, sessionId: 'sess-1', impersonatedBy: null }),
    ).rejects.toBeInstanceOf(ImpersonationRejectedError);
  });
});
