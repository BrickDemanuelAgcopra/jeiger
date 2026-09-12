/**
 * Account deletion, restore and immediate erasure (`AUTH-6`).
 *
 * PRD `AUTH-6`: "Account deletion with 28-day restore window and
 * immediate-erasure request". Feature map §1 adds the business column —
 * "Business account closure" — which is the same operation on an account whose
 * `user_type` is not `consumer`, not a second code path: a closure that behaved
 * differently would be a second set of rules for the same right.
 *
 * **Deletion is a status plus a deadline, and the deadline is stamped on the
 * row.** `restore_until = now + privacy.deletion_restore_window_days`, computed
 * once at deletion rather than derived at read time, so an account deleted
 * under a 28-day rule keeps the 28 days it was promised even if an operator
 * later shortens the window. The erasure sweep reads the column, never the
 * config row.
 *
 * **Deleting signs the account out everywhere, including here.** The session
 * that asked is revoked with the rest: an access token that keeps working for
 * fifteen minutes after "delete my account" is a client showing a screen that
 * is no longer true, and `RevocationCache` makes the revocation immediate.
 *
 * **The password is re-entered.** Not because the session is in doubt, but
 * because after twenty-eight days this cannot be undone by anybody, and a
 * borrowed unlocked laptop should not be enough. An account with no password —
 * P11's social-only case — is not asked for one, because there is nothing to
 * ask for; the deletion email is what reaches its owner either way.
 *
 * **Restore is a link, not a session.** A deleted account cannot authenticate —
 * that is what the status is *for* — so the way back in is the single-use token
 * in the deletion email, under the same hashed/expiring rules as a reset link.
 * It lasts exactly as long as the window.
 *
 * **"Immediate erasure" enqueues, and also records a `data_requests` row.** The
 * job is what makes it immediate; the row is what makes it answerable six
 * months later, and it is the same queue feature map §38 gives the support
 * console.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import type { AccountDeletionResponse } from '@jeiger/contracts';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { PasswordHasher } from '../crypto/password-hasher.js';
import { RequestFingerprint } from '../crypto/request-fingerprint.js';
import { DataRequest } from '../entities/data-request.entity.js';
import { UserCredential } from '../entities/user-credential.entity.js';
import { User } from '../entities/user.entity.js';
import { IdentityNotifications } from '../identity-notifications.service.js';
import {
  AccountLifecycleError,
  InvalidCredentialsError,
  type RequestContext,
} from '../identity.types.js';
import { SingleUseTokenService } from '../tokens/single-use-token.service.js';
import { SessionService } from '../session/session.service.js';
import { ActivityTrailService } from '../activity/activity-trail.service.js';
import { ERASE_USER_JOB } from './erasure.jobs.js';

@Injectable()
export class DeletionService {
  private readonly logger = new Logger(DeletionService.name);

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(UserCredential) private readonly credentials: Repository<UserCredential>,
    @InjectRepository(DataRequest) private readonly requests: Repository<DataRequest>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly passwords: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly tokens: SingleUseTokenService,
    private readonly notifications: IdentityNotifications,
    private readonly activity: ActivityTrailService,
    private readonly fingerprint: RequestFingerprint,
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * Schedule a deletion (`AUTH-6`; business closure is the same call).
   *
   * Idempotent in effect but not silently: a second request on an account that
   * is already deleted answers `already_deleted` with the date it was scheduled
   * for, so the client can say "already scheduled for the 4th" rather than
   * "error".
   */
  async requestDeletion(
    user: User,
    password: string | undefined,
    reason: string | undefined,
    context: RequestContext,
  ): Promise<AccountDeletionResponse> {
    if (user.deletedAt !== null) {
      throw new AccountLifecycleError(
        'already_deleted',
        'This account is already scheduled for deletion.',
      );
    }

    await this.assertOwnerPresent(user, password);

    const windowDays = await this.config.get(
      'privacy.deletion_restore_window_days',
      user.country === null ? {} : { region: user.country },
    );
    const deletedAt = new Date();
    const restoreUntil = new Date(deletedAt.getTime() + windowDays * 24 * 60 * 60 * 1000);

    // `status` *and* the two timestamps: the status is what every read path
    // tests in one field, and the timestamps are what the sweep and the restore
    // window need. Folding them into one would mean either a status that cannot
    // express a deadline or a deadline every query has to compute.
    await this.users.update({ id: user.id }, { status: 'deleted', deletedAt, restoreUntil });

    // Everywhere, including the caller's own session. See the file header.
    const revoked = await this.sessions.revokeAll(user.id, 'account_status');

    // Issued after the row is written, so a failure to send the email leaves an
    // account that is deleted and restorable rather than one that is neither.
    // The *hashed* IP, as every other `user_tokens` row holds — the column is
    // CHECK-constrained to a hex digest, which is how the integration suite
    // caught this being handed a raw address.
    const token = await this.tokens.issue(
      user.id,
      'account_restore',
      this.fingerprint.hashIp(context.ip),
    );
    await this.notifications.sendDeletionScheduled(user, token.token, restoreUntil);
    await this.activity.record({
      userId: user.id,
      action: 'account_deleted',
      context,
      detail: reason ?? null,
    });

    this.logger.log(
      `user ${user.id} (${user.userType}) scheduled for deletion; restorable until ` +
        restoreUntil.toISOString(),
    );

    return {
      deletedAt: deletedAt.toISOString(),
      restoreUntil: restoreUntil.toISOString(),
      sessionsRevoked: revoked,
    };
  }

  /**
   * Undo a deletion, from the link in the email.
   *
   * The token is consumed first: a restore that failed after the account was
   * reactivated would leave a live account and a live link, and the link is a
   * credential for an account that can then sign in.
   */
  async restore(token: string, context: RequestContext): Promise<{ userId: string }> {
    const userId = await this.tokens.consume('account_restore', token);

    const user = await this.users.findOne({ where: { id: userId } });
    if (user === null || user.deletedAt === null) {
      throw new AccountLifecycleError('not_deleted', 'This account is not scheduled for deletion.');
    }
    if (user.restoreUntil === null || user.restoreUntil.getTime() <= Date.now()) {
      // The sweep has either run or is about to; either way there is nothing to
      // bring back, and saying so is better than a success the user cannot use.
      throw new AccountLifecycleError(
        'window_expired',
        'The window for restoring this account has closed.',
      );
    }

    await this.users.update(
      { id: userId },
      { status: 'active', deletedAt: null, restoreUntil: null },
    );
    await this.activity.record({ userId, action: 'account_restored', context });
    this.logger.log(`user ${userId} restored`);

    return { userId };
  }

  /**
   * Waive the restore window (`AUTH-6`, "immediate-erasure request").
   *
   * Requires the account to be deleted first, and that is not a formality: the
   * restore window is the safety net, and removing it is a second, separate
   * decision. Asking for both in one call would let one mis-click do what
   * twenty-eight days exist to prevent.
   */
  async requestImmediateErasure(
    user: User,
    context: RequestContext,
  ): Promise<{ requestId: string }> {
    if (user.deletedAt === null) {
      throw new AccountLifecycleError(
        'not_deleted',
        'Delete the account first; immediate erasure waives the restore window.',
      );
    }

    const request = await this.dataSource.transaction(async (manager) => {
      const row = await manager.save(
        manager.create(DataRequest, {
          userId: user.id,
          kind: 'erasure',
          status: 'pending',
          requestedIpHash: this.fingerprint.hashIp(context.ip),
        }),
      );
      // The window closes now. The sweep reads `restore_until` and nothing else,
      // so this is the whole of "waive it" — and it means a failure to enqueue
      // below still erases the account on the next nightly run.
      await manager.update(User, { id: user.id }, { restoreUntil: new Date() });
      return row;
    });

    await this.queues.add(
      'erasure',
      ERASE_USER_JOB,
      { userId: user.id, requestId: request.id },
      // The account id, so a client that retries the request does not enqueue a
      // second erasure of the same account.
      { idempotencyKey: `erase-user:${user.id}` },
    );

    await this.activity.record({ userId: user.id, action: 'erasure_requested', context });
    this.logger.log(`user ${user.id} requested immediate erasure (request ${request.id})`);
    return { requestId: request.id };
  }

  /** Whether the caller is who the password says. Skipped when there is none. */
  private async assertOwnerPresent(user: User, password: string | undefined): Promise<void> {
    const credential = await this.credentials.findOne({ where: { userId: user.id } });
    if (credential === null) return;

    if (
      password === undefined ||
      !(await this.passwords.verify(credential.passwordHash, password))
    ) {
      throw new InvalidCredentialsError();
    }
  }

  /** Every request this account has made, newest first. For `/me/account`. */
  async requestsFor(userId: string): Promise<DataRequest[]> {
    return this.requests.find({ where: { userId }, order: { requestedAt: 'DESC' }, take: 50 });
  }
}
