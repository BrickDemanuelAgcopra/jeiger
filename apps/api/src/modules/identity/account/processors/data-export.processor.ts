/**
 * The `data-export` queue: build one subject-access export (`AUTH-6`).
 *
 * Four steps, in this order and for these reasons:
 *
 * 1. **Mark it `processing`**, so a user refreshing the settings page sees
 *    something true and a second request is folded into this one rather than
 *    starting a second build.
 * 2. **Build the document.** `AccountExportService` reads every store and
 *    validates the result against its own contract before returning.
 * 3. **Write it to the private bucket**, under the account's own prefix — so
 *    an erasure, which deletes by that prefix, takes any leftover export with
 *    it without needing to know exports exist.
 * 4. **Publish and announce**, in that order. `publishExport` mints the
 *    download token and returns it *once*; the email is the only place it ever
 *    appears. Announcing first would mean a link to a request that is not yet
 *    ready.
 *
 * **A failure is recorded on the row, not only in the queue.** A request stuck
 * at `pending` forever is indistinguishable from a worker that is down, and the
 * person waiting for their data is entitled to be told. The job still throws
 * afterwards, so BullMQ retries and the dead-letter queue catches the last
 * attempt.
 *
 * **An export of an erased account is a failure, not an empty file.** The two
 * jobs race by construction — somebody can ask for their data and then delete
 * their account — and producing a document with no subject in it would be worse
 * than saying so.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../../infra/queue/base.processor.js';
import { QueueService } from '../../../../infra/queue/queue.service.js';
import type { QueueName } from '../../../../infra/queue/queue.constants.js';
import { StorageService } from '../../../../infra/storage/storage.service.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { IdentityNotifications } from '../../identity-notifications.service.js';
import {
  AUTH_LINK_PATHS,
  EXPORT_OBJECT_FOLDER,
  USER_OBJECT_PREFIX,
} from '../../identity.constants.js';
import { UserStore } from '../../user-store.service.js';
import { AccountExportService, ExportSubjectMissingError } from '../account-export.service.js';
import { DataRequestService } from '../data-request.service.js';
import type { BuildExportJob } from '../erasure.jobs.js';

@Injectable()
@Processor('data-export')
export class DataExportProcessor extends JeigerWorkerHost<BuildExportJob, void> {
  protected readonly queue: QueueName = 'data-export';

  constructor(
    queues: QueueService,
    private readonly exports: AccountExportService,
    private readonly requests: DataRequestService,
    private readonly storage: StorageService,
    private readonly users: UserStore,
    private readonly notifications: IdentityNotifications,
    private readonly config: ConfigStore,
  ) {
    super(queues);
  }

  protected async handle(job: Job<BuildExportJob>): Promise<void> {
    const { requestId, userId } = job.data;

    const user = await this.users.findById(userId);
    if (user === null) {
      await this.requests.markFailed(requestId, 'The account no longer exists.');
      // Unrecoverable: an account does not come back, so four more attempts
      // would be four more reads of a row that is not there.
      throw new UnrecoverableError(`Cannot export user ${userId}: the account is gone.`);
    }

    await this.requests.markStatus(requestId, 'processing');

    let bytes: Buffer;
    try {
      bytes = this.exports.serialise(await this.exports.build(requestId, userId));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      await this.requests.markFailed(requestId, message);
      if (error instanceof ExportSubjectMissingError) {
        throw new UnrecoverableError(message);
      }
      throw error;
    }

    const objectKey = `${USER_OBJECT_PREFIX}/${userId}/${EXPORT_OBJECT_FOLDER}/${requestId}.json`;
    await this.storage.putObject('private', objectKey, bytes, 'application/json');

    const published = await this.requests.publishExport(
      requestId,
      objectKey,
      bytes.byteLength,
      user.country,
    );

    await this.notifications.sendExportReady(
      user,
      await this.downloadUrl(requestId, published.token),
      published.expiresAt,
    );

    this.logger.log(
      `built export ${requestId} for user ${userId} (${String(bytes.byteLength)} bytes), ` +
        `downloadable until ${published.expiresAt.toISOString()}`,
    );
  }

  /**
   * `<web base>/account/exports/<requestId>/<token>`.
   *
   * Both segments in the path rather than a query string, for the reason
   * `AUTH_LINK_PATHS` gives: a template body is administrator input and goes
   * through Handlebars with escaping on, so a `?` and an `&` come out encoded
   * in the plain-text alternative. A base64url token in a path segment has
   * nothing to escape.
   */
  private async downloadUrl(requestId: string, token: string): Promise<string> {
    const base = await this.config.get('notification.web_base_url');
    return new URL(
      `${AUTH_LINK_PATHS.downloadExport}/${requestId}/${encodeURIComponent(token)}`,
      base,
    ).toString();
  }
}
