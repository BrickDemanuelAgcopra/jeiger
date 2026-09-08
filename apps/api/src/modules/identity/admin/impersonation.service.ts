/**
 * Administrative impersonation (`AUTH-7`, feature map §1 "Secure admin
 * impersonation with audit").
 *
 * Support needs to see what a caller sees. That is a genuinely useful power and
 * a genuinely dangerous one, so every part of this file is a limit on it.
 *
 * **A reason is required and it is not a formality.** The route's DTO enforces
 * a floor and `security.impersonation_reason_min_length` may raise it; the
 * reason goes into `admin_audit` at the start and again at the stop. Six months
 * later "why was this operator inside this account" has an answer, which is the
 * only thing that makes the feature reviewable.
 *
 * **Four refusals, and each closes a real hole.**
 *
 * - *An internal-role holder may not be impersonated.* Without this, "support
 *   impersonates a Super Admin" is a two-step privilege escalation from the
 *   weakest internal role to the strongest, and the audit trail would name the
 *   Super Admin as the actor for everything that followed.
 * - *An operator may not impersonate themselves.* It changes nothing about
 *   what they can do and everything about whose name is on it.
 * - *An impersonated session may not start another.* Chaining would make the
 *   `act` claim a lie about which human is at the keyboard.
 * - *A banned or deleted account may not be impersonated.* There is no support
 *   to give inside an account nobody can sign in to, and an erasure in flight
 *   must not acquire new sessions.
 *
 * **The session is real, short and cannot be extended.** A `user_sessions` row
 * with `impersonated_by` set and **no refresh token**, so its whole lifetime is
 * `security.impersonation_ttl_minutes` and stopping it is an ordinary
 * revocation rather than a promise. `RolesGuard` refuses every gated route to a
 * session carrying `imp`, so the operator sees the product as the user and can
 * never act as an administrator through it.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  hasInternalRole,
  type ImpersonationDenyReason,
  type ImpersonationSession,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AuditService } from '../../config/audit.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { ActivityTrailService } from '../activity/activity-trail.service.js';
import { SessionService } from '../session/session.service.js';
import { AccessTokenService } from '../tokens/access-token.service.js';
import { UserStore } from '../user-store.service.js';

/** The `admin_audit` verbs, so both ends of one impersonation are searchable. */
export const IMPERSONATION_AUDIT_ACTIONS = {
  start: 'user.impersonate.start',
  stop: 'user.impersonate.stop',
} as const;

export const IMPERSONATION_AUDIT_ENTITY_TYPE = 'user';

/** Raised for every refusal. The reason reaches the operator, who is trusted. */
export class ImpersonationRejectedError extends Error {
  constructor(
    readonly reason: ImpersonationDenyReason,
    message: string,
  ) {
    super(message);
    this.name = 'ImpersonationRejectedError';
  }
}

@Injectable()
export class ImpersonationService {
  private readonly logger = new Logger(ImpersonationService.name);

  constructor(
    private readonly users: UserStore,
    private readonly sessions: SessionService,
    private readonly accessTokens: AccessTokenService,
    private readonly rbac: RbacService,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    private readonly activity: ActivityTrailService,
  ) {}

  /**
   * Begin acting as `subjectId`.
   *
   * The audit row is written *before* the token is minted. A start that failed
   * halfway would otherwise leave a live impersonation nobody recorded — and
   * the extra row when minting then fails is the harmless direction: it says an
   * operator tried, which is true.
   */
  async start(input: {
    readonly operator: { readonly id: string; readonly impersonatedBy: string | null };
    readonly subjectId: string;
    readonly reason: string;
  }): Promise<ImpersonationSession> {
    const { operator, subjectId, reason } = input;

    if (operator.impersonatedBy !== null) {
      throw new ImpersonationRejectedError(
        'already_impersonating',
        'Stop the current impersonation before starting another.',
      );
    }
    if (operator.id === subjectId) {
      throw new ImpersonationRejectedError('self', 'You are already signed in as that account.');
    }

    await this.requireReasonLength(reason);

    const subject = await this.users.findById(subjectId);
    if (subject === null) {
      throw new ImpersonationRejectedError('not_found', 'No such account.');
    }
    if (subject.status !== 'active' || subject.deletedAt !== null) {
      throw new ImpersonationRejectedError(
        'not_active',
        'That account is not active, so there is nothing to sign in to.',
      );
    }

    // The escalation boundary. Read from the store rather than from a cached
    // principal, because the question is about the *subject*, who is not making
    // this request and whose roles may have changed a second ago.
    const subjectRoles = await this.rbac.rolesOf(subjectId);
    if (hasInternalRole(subjectRoles)) {
      throw new ImpersonationRejectedError(
        'internal_role',
        'An account holding an internal role cannot be impersonated.',
      );
    }

    const ttlMinutes = await this.config.get('security.impersonation_ttl_minutes');

    await this.audit.record({
      actorId: operator.id,
      action: IMPERSONATION_AUDIT_ACTIONS.start,
      entityType: IMPERSONATION_AUDIT_ENTITY_TYPE,
      entityId: subjectId,
      before: null,
      after: { reason, ttlMinutes },
    });

    const session = await this.sessions.openImpersonation(subjectId, operator.id, ttlMinutes);

    const access = await this.accessTokens.mint({
      userId: subject.id,
      sessionId: session.sessionId,
      userType: subject.userType,
      emailVerified: subject.emailVerifiedAt !== null,
      impersonatedBy: operator.id,
      ttlMinutesOverride: ttlMinutes,
    });

    // `AUTH-8`: the subject's own trail records that somebody was inside their
    // account, with the reason and **not** the operator's identity — naming a
    // member of staff in a user's data export is not something this log does.
    await this.activity.record({
      userId: subjectId,
      action: 'impersonation_started',
      sessionId: session.sessionId,
      detail: reason,
    });

    this.logger.log(
      `operator ${operator.id} began impersonating ${subjectId} for ${ttlMinutes} minutes`,
    );

    return {
      sessionId: session.sessionId,
      banner: {
        impersonating: true,
        actorId: operator.id,
        subjectId,
        expiresAt: access.expiresAt.toISOString(),
      },
      tokens: {
        tokenType: 'Bearer',
        accessToken: access.token,
        accessTokenExpiresAt: access.expiresAt.toISOString(),
        sessionId: session.sessionId,
      },
    };
  }

  /**
   * Stop one.
   *
   * Called with the impersonated principal itself — the operator is holding the
   * impersonation token, not their own — so the session id comes from
   * `request.user` and the operator from its `impersonatedBy`. There is no way
   * to phrase a stop that ends somebody else's impersonation, which is the
   * point: `revokeFamily` needs a session id, and the only id the caller can
   * supply is the one they are using.
   */
  async stop(principal: {
    readonly id: string;
    readonly sessionId: string;
    readonly impersonatedBy: string | null;
  }): Promise<void> {
    if (principal.impersonatedBy === null) {
      throw new ImpersonationRejectedError('not_found', 'This session is not an impersonation.');
    }

    await this.sessions.revokeFamily(principal.sessionId, 'impersonation_ended');

    await this.audit.record({
      actorId: principal.impersonatedBy,
      action: IMPERSONATION_AUDIT_ACTIONS.stop,
      entityType: IMPERSONATION_AUDIT_ENTITY_TYPE,
      entityId: principal.id,
      before: { sessionId: principal.sessionId },
      after: null,
    });

    await this.activity.record({
      userId: principal.id,
      action: 'impersonation_ended',
      sessionId: principal.sessionId,
    });
  }

  /**
   * Enforce `security.impersonation_reason_min_length`.
   *
   * The DTO already enforces the schema floor, so this only ever *raises* the
   * bar — the "a config row may tighten a control, never loosen it" rule
   * ADR-014 states, and what keeps the P13 acceptance criterion true whatever
   * an administrator writes.
   */
  private async requireReasonLength(reason: string): Promise<void> {
    const minimum = await this.config.get('security.impersonation_reason_min_length');
    if (reason.trim().length < minimum) {
      throw new ImpersonationRejectedError(
        'reason_too_short',
        `A reason of at least ${minimum} characters is required.`,
      );
    }
  }
}
