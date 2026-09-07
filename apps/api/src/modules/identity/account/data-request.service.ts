/**
 * The `data_requests` queue: exports, support recovery, and the download
 * (`AUTH-6`, feature map §1 and §38).
 *
 * Three flows and one table. `DeletionService` owns the erasure kind because it
 * owns the window that erasure waives; everything else is here.
 *
 * **The download is an application token, not a signed URL.**
 * `StorageService` caps a signed URL at an hour and refuses to be argued with,
 * and `AUTH-6`'s "signed, expiring download" has to survive an email round trip
 * and a weekend. So the link carries 256 bits of `randomBytes`, only its
 * `sha256` is stored, the endpoint checks it against `download_expires_at`, and
 * *then* a short-lived signed URL is minted. Three things follow, all of them
 * the reason:
 *
 *  - the bucket's ceiling is never widened;
 *  - revoking a download is one `UPDATE`, where a signed URL already in an
 *    inbox cannot be recalled at all;
 *  - the URL the object store ever sees lives for five minutes.
 *
 * **A repeated export is refused, politely.** `privacy.export_cooldown_hours`
 * exists because an export is a full read of every store for one account —
 * cheap to ask for, expensive to serve — and GDPR Art. 12(5) permits refusing
 * manifestly excessive repeat requests. The refusal carries how long to wait,
 * because a client that has to guess retries immediately.
 *
 * **A recovery request never says whether it matched.** It is `@Public()`, it
 * answers 202 for every input, and it stores the claimed identifier as a
 * ciphertext plus a blind index. An operator searches the queue by address; the
 * queue never lists addresses. That is the same rule `/auth/password/forgot`
 * follows and the stronger version of it: this endpoint takes a phone number
 * too, and "does this number have an account" is a disclosure in its own right
 * on a platform with a dating product.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, Not, Repository } from 'typeorm';
import type { DataRequestStatus } from '@jeiger/contracts';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { StorageService } from '../../../infra/storage/storage.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { BlindIndex } from '../crypto/blind-index.js';
import { PiiCipher } from '../crypto/pii-cipher.js';
import { RequestFingerprint } from '../crypto/request-fingerprint.js';
import { DataRequest } from '../entities/data-request.entity.js';
import { DataRequestRejectedError, type RequestContext } from '../identity.types.js';
import { hashOpaqueToken, mintOpaqueToken } from '../tokens/opaque-token.js';
import { BUILD_EXPORT_JOB } from './erasure.jobs.js';

/** A live download: where the file is, and how long the caller has. */
export interface DownloadGrant {
  readonly url: string;
  readonly expiresAt: Date;
}

/** How long the signed URL handed to the browser lives, in seconds. */
const SIGNED_URL_TTL_SECONDS = 300;

@Injectable()
export class DataRequestService {
  private readonly logger = new Logger(DataRequestService.name);

  constructor(
    @InjectRepository(DataRequest) private readonly requests: Repository<DataRequest>,
    private readonly queues: QueueService,
    private readonly storage: StorageService,
    private readonly cipher: PiiCipher,
    private readonly blindIndex: BlindIndex,
    private readonly fingerprint: RequestFingerprint,
    private readonly config: ConfigStore,
  ) {}

  /* --------------------------------------------------------------- exports */

  /**
   * Ask for a copy of everything (`AUTH-6`).
   *
   * A request that is still building is returned as-is rather than duplicated:
   * asking twice while the job runs is a double-click, not a second right.
   */
  async requestExport(
    userId: string,
    country: string | null,
    context: RequestContext,
  ): Promise<DataRequest> {
    const inFlight = await this.requests.findOne({
      where: [
        { userId, kind: 'export', status: 'pending' },
        { userId, kind: 'export', status: 'processing' },
      ],
      order: { requestedAt: 'DESC' },
    });
    if (inFlight !== null) return inFlight;

    await this.assertOutsideCooldown(userId, country);

    const request = await this.requests.save(
      this.requests.create({
        userId,
        kind: 'export',
        status: 'pending',
        requestedIpHash: this.fingerprint.hashIp(context.ip),
      }),
    );

    await this.queues.add(
      'data-export',
      BUILD_EXPORT_JOB,
      { requestId: request.id, userId },
      // The request id: a redelivered enqueue builds one file, not two.
      { idempotencyKey: `build-export:${request.id}` },
    );

    this.logger.log(`user ${userId} requested a data export (request ${request.id})`);
    return request;
  }

  /** Every request this account has made, newest first. */
  async listFor(userId: string): Promise<DataRequest[]> {
    return this.requests.find({ where: { userId }, order: { requestedAt: 'DESC' }, take: 50 });
  }

  /**
   * Mark an export ready, and mint the link that will be emailed.
   *
   * Called by the processor once the file is in the bucket. Returns the *plain*
   * token exactly once — only its digest is stored — which is why the caller is
   * the same function that sends the email.
   */
  async publishExport(
    requestId: string,
    objectKey: string,
    sizeBytes: number,
    country: string | null,
  ): Promise<{ token: string; expiresAt: Date }> {
    const ttlHours = await this.config.get(
      'privacy.export_download_ttl_hours',
      country === null ? {} : { region: country },
    );
    const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
    const minted = mintOpaqueToken();

    await this.requests.update(
      { id: requestId },
      {
        status: 'ready',
        objectKey,
        sizeBytes: String(sizeBytes),
        downloadTokenHash: minted.hash,
        downloadExpiresAt: expiresAt,
        completedAt: new Date(),
      },
    );

    return { token: minted.token, expiresAt };
  }

  /** Record a job that could not finish, so the queue is not silently empty. */
  async markFailed(requestId: string, reason: string): Promise<void> {
    await this.requests.update(
      { id: requestId },
      { status: 'failed', note: reason.slice(0, 2_000), completedAt: new Date() },
    );
  }

  async markStatus(requestId: string, status: DataRequestStatus): Promise<void> {
    await this.requests.update({ id: requestId }, { status });
  }

  /**
   * Redeem a download token for a short-lived signed URL.
   *
   * The token is looked up by digest — a single indexed equality, and the same
   * reason `refresh_tokens` is stored that way — and scoped by `user_id`, so a
   * token that somehow belonged to another account cannot be redeemed here. An
   * unknown token, another user's request and a request that never had a
   * download all answer `not_found`, so the route is not an existence oracle.
   *
   * The token is deliberately **not** consumed on use: a "download" that works
   * once fails the moment a mail client prefetches the link or the browser
   * retries a dropped connection, and the window is what bounds the exposure.
   */
  async redeemDownload(userId: string, requestId: string, token: string): Promise<DownloadGrant> {
    const request = await this.requests.findOne({
      where: { id: requestId, userId, downloadTokenHash: hashOpaqueToken(token) },
    });
    if (request === null || request.objectKey === null) {
      throw new DataRequestRejectedError('not_found', 'No such download.');
    }
    if (request.status === 'pending' || request.status === 'processing') {
      throw new DataRequestRejectedError('not_ready', 'That export is still being prepared.');
    }
    if (request.downloadExpiresAt === null || request.downloadExpiresAt.getTime() <= Date.now()) {
      throw new DataRequestRejectedError(
        'expired',
        'That download has expired. Request a new copy of your data.',
      );
    }

    const url = await this.storage.signedGetUrl(
      'private',
      request.objectKey,
      SIGNED_URL_TTL_SECONDS,
    );
    return { url, expiresAt: request.downloadExpiresAt };
  }

  /**
   * Exports whose window has closed, so the sweep can delete the files.
   *
   * The row survives — "you asked for your data on the 4th" is part of the
   * account's own history and appears in the next export — but the object and
   * the token do not, because a file nobody can download is a file nobody
   * should be storing.
   */
  async findExpiredDownloads(limit: number, now: Date = new Date()): Promise<DataRequest[]> {
    return this.requests.find({
      where: {
        kind: 'export',
        status: 'ready',
        downloadExpiresAt: LessThan(now),
        objectKey: Not(IsNull()),
      },
      order: { downloadExpiresAt: 'ASC' },
      take: limit,
    });
  }

  /** Delete a lapsed export's file and clear the link. Idempotent. */
  async retireDownload(request: DataRequest): Promise<void> {
    if (request.objectKey !== null) {
      await this.storage.deleteObject('private', request.objectKey);
    }
    await this.requests.update(
      { id: request.id },
      { status: 'completed', objectKey: null, downloadTokenHash: null, downloadExpiresAt: null },
    );
  }

  /* -------------------------------------------------------------- recovery */

  /**
   * Record a support-assisted recovery request (feature map §1).
   *
   * Returns the row so the caller can quote a reference id, and nothing else.
   * The account is **not** looked up: matching the identifier here would put
   * "does this account exist" into a timing difference on a public endpoint,
   * and an operator with the console can do the lookup with an audit trail
   * behind it.
   */
  async recordRecoveryRequest(
    identifier: { email?: string; phone?: string },
    note: string,
    context: RequestContext,
  ): Promise<DataRequest> {
    const subject = identifier.email ?? identifier.phone ?? '';
    const subjectIndex =
      identifier.email === undefined
        ? this.blindIndex.forPhone(subject)
        : this.blindIndex.forEmail(subject);

    const request = await this.requests.save(
      this.requests.create({
        userId: null,
        kind: 'recovery',
        status: 'pending',
        subjectIndex,
        subjectEncrypted: this.cipher.encrypt('data_requests.subject', subject),
        requestedIpHash: this.fingerprint.hashIp(context.ip),
        note: note.slice(0, 2_000),
      }),
    );

    this.logger.log(`recorded an account-recovery request (${request.id})`);
    return request;
  }

  /* ----------------------------------------------------------------- guard */

  /** `privacy.export_cooldown_hours`, counted from the last *accepted* request. */
  private async assertOutsideCooldown(userId: string, country: string | null): Promise<void> {
    const cooldownHours = await this.config.get(
      'privacy.export_cooldown_hours',
      country === null ? {} : { region: country },
    );
    if (cooldownHours === 0) return;

    const last = await this.requests.findOne({
      where: { userId, kind: 'export' },
      order: { requestedAt: 'DESC' },
    });
    if (last === null) return;

    const readyAt = last.requestedAt.getTime() + cooldownHours * 60 * 60 * 1000;
    const waitMs = readyAt - Date.now();
    if (waitMs <= 0) return;

    throw new DataRequestRejectedError(
      'cooldown',
      'You have already asked for a copy of your data recently.',
      Math.ceil(waitMs / 1000),
    );
  }
}
