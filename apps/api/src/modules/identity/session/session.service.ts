/**
 * Sessions, devices, refresh-token rotation and reuse detection (`AUTH-3`,
 * PDD §15).
 *
 * The whole security argument of this file is one paragraph long.
 *
 * A refresh token is a bearer credential that lives for days, so it must be
 * *rotated*: every use exchanges it for a new one and marks the old one spent.
 * A token that has already been spent, presented again, means two parties hold
 * copies — the legitimate client and someone else — and there is no way to tell
 * which one is asking. So the response is not "reject this token" but "revoke
 * the entire family": every token descended from that login dies, both parties
 * are logged out, and the real user re-authenticates with a password the
 * attacker does not have. Rejecting only the replayed token would leave the
 * attacker's freshly rotated one working.
 *
 * ```
 * login ─▶ session (family)
 *            └─ t1 ──rotate──▶ t2 ──rotate──▶ t3   ← live
 *                 └─ presented again  ⇒ revoke the family, kill t2 and t3
 * ```
 *
 * **Rotation is one transaction with a conditional update.** Marking a token
 * spent is `UPDATE … WHERE id = $1 AND used_at IS NULL`, and the exchange
 * proceeds only if that touched a row. Two concurrent refreshes with the same
 * token therefore produce one success and one reuse detection, which is the
 * correct reading — a read-then-write would hand both of them a new token and
 * detect nothing.
 *
 * **The family's expiry never moves.** `security.refresh_token_ttl_days` is an
 * absolute lifetime from login, not an idle timeout: a rotation issues a new
 * token but inherits the session's `expires_at`, so an actively used session
 * still requires re-authentication on schedule.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { sessionBrandAllowed } from '@jeiger/contracts';
import { DataSource, In, IsNull, MoreThan, Not, Repository, type EntityManager } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import { RefreshToken } from '../entities/refresh-token.entity.js';
import { User } from '../entities/user.entity.js';
import { UserDevice } from '../entities/user-device.entity.js';
import { UserSession, type SessionRevocationReason } from '../entities/user-session.entity.js';
import { normaliseUserAgent, RequestFingerprint } from '../crypto/request-fingerprint.js';
import {
  AccountNotUsableError,
  RefreshRejectedError,
  type RequestContext,
} from '../identity.types.js';
import { hashOpaqueToken, mintOpaqueToken } from '../tokens/opaque-token.js';
import { RevocationCache } from './revocation-cache.js';

/** A session plus the refresh token that was just issued for it. */
export interface IssuedSession {
  readonly sessionId: string;
  readonly refreshToken: string;
  readonly refreshTokenExpiresAt: Date;
  /** True when this login was from a device the account has not been seen on. */
  readonly newDevice: boolean;
}

/** What a successful rotation yields. */
export interface RotatedSession {
  readonly sessionId: string;
  readonly userId: string;
  readonly refreshToken: string;
  readonly refreshTokenExpiresAt: Date;
}

/**
 * What revoking by a presented token yields.
 *
 * The user id comes back as well as the count because `AUTH-8`'s activity trail
 * has to attribute the logout to somebody, and a token is the only thing the
 * caller holds. `null` means the token matched nothing at all — which is also
 * `revoked: 0`, and deliberately indistinguishable to the caller.
 */
export interface RevocationByToken {
  readonly revoked: number;
  readonly userId: string | null;
}

/** One row of the device list (feature map §1). */
export interface SessionWithDevice {
  readonly session: UserSession;
  readonly device: UserDevice | null;
}

/**
 * What the rotation transaction returns.
 *
 * A verdict rather than a thrown error, because throwing rolls the transaction
 * back — see `rotate()`. `revokeSessionId` is present exactly when the reason
 * is reuse, and is what the caller acts on after the commit.
 */
type RotationOutcome =
  | { readonly ok: true; readonly rotated: RotatedSession }
  | {
      readonly ok: false;
      readonly reason: 'unknown' | 'expired' | 'revoked' | 'reused' | 'other_brand';
      readonly revokeSessionId?: string;
    };

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(
    @InjectRepository(UserSession) private readonly sessions: Repository<UserSession>,
    @InjectRepository(RefreshToken) private readonly tokens: Repository<RefreshToken>,
    @InjectRepository(UserDevice) private readonly devices: Repository<UserDevice>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigStore,
    private readonly fingerprint: RequestFingerprint,
    private readonly revocations: RevocationCache,
  ) {}

  /**
   * Open a session: record the device, create the family, issue token one.
   *
   * One transaction, because a session without its first token is a login that
   * silently produced nothing refreshable.
   */
  async open(userId: string, context: RequestContext): Promise<IssuedSession> {
    const ttlDays = await this.config.get('security.refresh_token_ttl_days');
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
    const minted = mintOpaqueToken();

    const result = await this.dataSource.transaction(async (manager) => {
      // TASK-107b · a session belongs to the account's home brand. Asked here,
      // the one place every way in (password, passkey, OTP, provider,
      // registration) opens one, and only after the caller proved who it is.
      if (!(await this.brandAllows(manager, userId, context))) {
        throw new AccountNotUsableError(
          'other_brand',
          'This account belongs to another storefront. Sign in there.',
        );
      }
      const { device, isNew } = await this.touchDevice(manager, userId, context);

      const session = await manager.save(
        manager.create(UserSession, {
          userId,
          deviceId: device?.id ?? null,
          expiresAt,
          lastUsedAt: new Date(),
        }),
      );

      await manager.save(
        manager.create(RefreshToken, {
          sessionId: session.id,
          tokenHash: minted.hash,
          expiresAt,
        }),
      );

      return { sessionId: session.id, newDevice: isNew };
    });

    // A fresh uuid cannot carry a stale marker in practice; clearing costs one
    // round trip and removes the one way a restored dump could produce a
    // session that is unusable with nothing to explain it.
    await this.revocations.clear(result.sessionId);

    return {
      sessionId: result.sessionId,
      refreshToken: minted.token,
      refreshTokenExpiresAt: expiresAt,
      newDevice: result.newDevice,
    };
  }

  /**
   * Open an impersonation session (`AUTH-7`).
   *
   * Everything about it is deliberately smaller than a login.
   *
   * **No refresh token.** A family with no tokens in it cannot be rotated, so
   * the impersonation's whole lifetime is the access token's — there is nothing
   * that can extend it, and `security.impersonation_ttl_minutes` is therefore a
   * ceiling rather than a suggestion. `rotate()` needs no special case: it looks
   * a presented token up and there is none to find.
   *
   * **No device row.** The operator's browser is not a device belonging to the
   * account being impersonated, and recording it as one would put a stranger's
   * user agent in the subject's own device list — a list they are shown, and
   * shown so they can spot exactly that.
   *
   * It *is* a real `user_sessions` row, which is what makes stopping it a
   * revocation rather than a promise: `revokeFamily(sessionId,
   * 'impersonation_ended')` kills it immediately, through the same Redis marker
   * the guard already checks on every request.
   */
  async openImpersonation(
    userId: string,
    operatorId: string,
    ttlMinutes: number,
  ): Promise<{ sessionId: string; expiresAt: Date }> {
    const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

    const session = await this.sessions.save(
      this.sessions.create({
        userId,
        deviceId: null,
        expiresAt,
        lastUsedAt: new Date(),
        impersonatedBy: operatorId,
      }),
    );

    await this.revocations.clear(session.id);
    return { sessionId: session.id, expiresAt };
  }

  /**
   * Exchange a refresh token for the next one.
   *
   * Throws {@link RefreshRejectedError} for every failure, and revokes the
   * family first when the reason is reuse.
   */
  async rotate(presentedToken: string, context: RequestContext): Promise<RotatedSession> {
    const presentedHash = hashOpaqueToken(presentedToken);

    // The transaction *returns* its verdict rather than throwing it. Throwing
    // out of a `transaction()` callback rolls the transaction back — which for
    // the reuse case would undo the very revocation the detection exists to
    // perform, leaving the attacker's rotated token live. Found by
    // `identity.integration.test.ts`, which is the only place it is visible.
    const outcome = await this.dataSource.transaction(async (manager): Promise<RotationOutcome> => {
      const existing = await manager.findOne(RefreshToken, {
        where: { tokenHash: presentedHash },
      });
      if (existing === null) return { ok: false, reason: 'unknown' };

      const session = await manager.findOne(UserSession, { where: { id: existing.sessionId } });
      if (session === null) return { ok: false, reason: 'unknown' };

      // Reuse first, before expiry and revocation: a replayed token that has
      // *also* expired is still a replayed token, and the family it belongs
      // to may well still be live.
      if (existing.usedAt !== null) {
        return { ok: false, reason: 'reused', revokeSessionId: session.id };
      }

      if (existing.revokedAt !== null || session.revokedAt !== null) {
        return { ok: false, reason: 'revoked' };
      }
      if (session.expiresAt.getTime() <= Date.now() || existing.expiresAt.getTime() <= Date.now()) {
        return { ok: false, reason: 'expired' };
      }
      // TASK-107b · refused before the token is spent and without revoking
      // anything: the family is still good on its own storefront.
      if (!(await this.brandAllows(manager, session.userId, context))) {
        return { ok: false, reason: 'other_brand' };
      }

      // The conditional update is what makes two concurrent refreshes resolve
      // to one success and one reuse rather than two successes.
      const spent = await manager.update(
        RefreshToken,
        { id: existing.id, usedAt: IsNull() },
        { usedAt: new Date() },
      );
      if (spent.affected !== 1) {
        return { ok: false, reason: 'reused', revokeSessionId: session.id };
      }

      const minted = mintOpaqueToken();
      const replacement = await manager.save(
        manager.create(RefreshToken, {
          sessionId: session.id,
          tokenHash: minted.hash,
          // Inherited, never extended — see the file header.
          expiresAt: session.expiresAt,
        }),
      );

      await manager.update(RefreshToken, { id: existing.id }, { replacedById: replacement.id });
      await manager.update(UserSession, { id: session.id }, { lastUsedAt: new Date() });
      if (session.deviceId !== null) {
        await this.touchDeviceLastSeen(manager, session.deviceId, context);
      }

      return {
        ok: true,
        rotated: {
          sessionId: session.id,
          userId: session.userId,
          refreshToken: minted.token,
          refreshTokenExpiresAt: session.expiresAt,
        },
      };
    });

    if (outcome.ok) return outcome.rotated;

    if (outcome.revokeSessionId !== undefined) {
      // A committed transaction of its own, then the Redis markers — so the
      // family really is dead by the time the caller sees the 401.
      await this.revokeFamily(outcome.revokeSessionId, 'reuse_detected');
      this.logger.error(
        `refresh-token reuse detected on session ${outcome.revokeSessionId}; ` +
          'the family has been revoked',
      );
    }

    throw new RefreshRejectedError(outcome.reason, outcome.revokeSessionId !== undefined);
  }

  /**
   * Whether `context`'s request may hold a session of `userId` (ADR-170 §2).
   * Nothing is read while `white_label` is off: the switch binds nothing.
   */
  private async brandAllows(
    manager: EntityManager,
    userId: string,
    context: RequestContext,
  ): Promise<boolean> {
    if (context.brand === undefined) return true;
    const owner = await manager.findOne(User, {
      where: { id: userId },
      select: { id: true, homeBrandId: true },
    });
    return sessionBrandAllowed(context.brand, owner?.homeBrandId ?? null);
  }

  /** Find a session by id — what the guard's status check reads. */
  async find(sessionId: string): Promise<UserSession | null> {
    return this.sessions.findOne({ where: { id: sessionId } });
  }

  /**
   * Revoke one family by id, in its own transaction, and write the marker.
   *
   * The shared tail of every revocation path. Idempotent: the conditional
   * `WHERE revoked_at IS NULL` means a second call changes nothing, which
   * matters because two concurrent replays of the same token both arrive here.
   */
  async revokeFamily(sessionId: string, reason: SessionRevocationReason): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const at = new Date();
      await manager.update(
        UserSession,
        { id: sessionId, revokedAt: IsNull() },
        { revokedAt: at, revokedReason: reason },
      );
      await manager.update(RefreshToken, { sessionId, revokedAt: IsNull() }, { revokedAt: at });
    });
    await this.markRevoked([sessionId]);
  }

  /**
   * Revoke the family a presented refresh token belongs to (logout).
   *
   * An unknown or already-dead token is not an error: logging out twice, or
   * from a client whose token has already expired, must still end at "you are
   * logged out". Returns how many sessions it actually ended.
   */
  async revokeByRefreshToken(
    presentedToken: string,
    reason: SessionRevocationReason,
  ): Promise<RevocationByToken> {
    const token = await this.tokens.findOne({
      where: { tokenHash: hashOpaqueToken(presentedToken) },
    });
    if (token === null) return { revoked: 0, userId: null };

    const session = await this.sessions.findOne({ where: { id: token.sessionId } });
    if (session === null) return { revoked: 0, userId: null };
    // The account is still named on an already-revoked session: a second logout
    // is not an error, and `AUTH-8`'s trail is more useful for recording that
    // somebody pressed the button than for counting how many families died.
    if (session.revokedAt !== null) return { revoked: 0, userId: session.userId };

    await this.revokeFamily(session.id, reason);
    return { revoked: 1, userId: session.userId };
  }

  /** Revoke one session the user picked out of their device list. */
  async revokeOne(
    userId: string,
    sessionId: string,
    reason: SessionRevocationReason,
  ): Promise<number> {
    // Scoped by `userId` in the query itself rather than checked afterwards:
    // one user must not be able to end another's session by guessing an id,
    // and a `WHERE` clause cannot be forgotten the way a follow-up `if` can.
    const session = await this.sessions.findOne({ where: { id: sessionId, userId } });
    if (session === null || session.revokedAt !== null) return 0;

    await this.revokeFamily(session.id, reason);
    return 1;
  }

  /**
   * Revoke every live session for a user — `POST /auth/sessions/revoke-all`,
   * and what a completed password reset calls.
   *
   * `except` keeps the caller's own session alive where that is the right
   * behaviour; a reset passes nothing, because after a reset every session
   * including the current one should require the new password.
   */
  async revokeAll(
    userId: string,
    reason: SessionRevocationReason,
    except?: string,
  ): Promise<number> {
    const live = await this.sessions.find({
      where: {
        userId,
        revokedAt: IsNull(),
        ...(except === undefined ? {} : { id: Not(except) }),
      },
    });
    if (live.length === 0) return 0;

    const ids = live.map((session) => session.id);
    await this.dataSource.transaction(async (manager) => {
      const at = new Date();
      await manager.update(UserSession, { id: In(ids) }, { revokedAt: at, revokedReason: reason });
      await manager.update(
        RefreshToken,
        { sessionId: In(ids), revokedAt: IsNull() },
        { revokedAt: at },
      );
    });
    await this.markRevoked(ids);
    return ids.length;
  }

  /**
   * The device list: every session that has not been revoked and has not
   * expired, newest first, each with the device it was opened from.
   *
   * Expired sessions are filtered rather than deleted — the rows are the
   * evidence P12's activity trail is built from — so the list shows what a user
   * would call "where I am logged in" and nothing else.
   */
  async listActive(userId: string): Promise<SessionWithDevice[]> {
    const sessions = await this.sessions.find({
      where: { userId, revokedAt: IsNull(), expiresAt: MoreThan(new Date()) },
      order: { lastUsedAt: 'DESC' },
    });

    const deviceIds = sessions
      .map((session) => session.deviceId)
      .filter((id): id is string => id !== null);

    const devices =
      deviceIds.length === 0 ? [] : await this.devices.find({ where: { id: In(deviceIds) } });
    const byId = new Map(devices.map((device) => [device.id, device]));

    return sessions.map((session) => ({
      session,
      device: session.deviceId === null ? null : (byId.get(session.deviceId) ?? null),
    }));
  }

  /**
   * Record the device this request came from, creating it on first sight.
   *
   * `isNew` is what decides whether the login is worth an
   * `account.security_alert`. A client that identified no device at all is not
   * "new" — it is unidentified, and alerting on every such login would train
   * users to ignore the alert.
   */
  private async touchDevice(
    manager: EntityManager,
    userId: string,
    context: RequestContext,
  ): Promise<{ device: UserDevice | null; isNew: boolean }> {
    const deviceHash = this.fingerprint.hashDevice(context.deviceId, context.userAgent);
    if (deviceHash === null) return { device: null, isNew: false };

    const existing = await manager.findOne(UserDevice, { where: { userId, deviceHash } });
    if (existing !== null) {
      await manager.update(
        UserDevice,
        { id: existing.id },
        { lastSeenAt: new Date(), ipHash: this.fingerprint.hashIp(context.ip) },
      );
      return { device: existing, isNew: false };
    }

    const created = await manager.save(
      manager.create(UserDevice, {
        userId,
        deviceHash,
        platform: context.platform ?? null,
        userAgent: normaliseUserAgent(context.userAgent),
        ipHash: this.fingerprint.hashIp(context.ip),
        lastSeenAt: new Date(),
      }),
    );
    return { device: created, isNew: true };
  }

  private async touchDeviceLastSeen(
    manager: EntityManager,
    deviceId: string,
    context: RequestContext,
  ): Promise<void> {
    await manager.update(
      UserDevice,
      { id: deviceId },
      { lastSeenAt: new Date(), ipHash: this.fingerprint.hashIp(context.ip) },
    );
  }

  /**
   * Write the Redis markers so already-issued access tokens stop working now
   * rather than at their expiry.
   *
   * Deliberately *after* the transaction commits: a marker written for a
   * revocation that then rolled back would log a user out of a session that is
   * still live, and there is nothing to undo it with.
   */
  private async markRevoked(sessionIds: readonly string[]): Promise<void> {
    const ttlSeconds = (await this.config.get('security.access_token_ttl_minutes')) * 60;
    await Promise.all(sessionIds.map((id) => this.revocations.revoke(id, ttlSeconds)));
  }
}
