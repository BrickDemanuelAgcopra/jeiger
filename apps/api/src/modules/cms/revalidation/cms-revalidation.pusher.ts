/**
 * Tell every consumer-web pod which cache tags to drop (P90 · `CMS-1`;
 * ADR-116 §4). Runs in `api-worker`, from the `cms` queue.
 *
 * - **Unconfigured is a no-op, not a failure.** Without `CMS_REVALIDATE_URL`
 *   nothing is pushed and the web's own `cacheLife` bounds how stale a page
 *   gets; a job that failed for want of a URL would retry into the dead-letter
 *   queue on every developer machine. A URL without a secret *is* a mistake,
 *   and is logged as one — but still not retried, because retrying cannot
 *   supply the secret.
 * - **Every address, or the job fails.** One pod that did not answer keeps
 *   serving the old page, so a partial push throws and BullMQ retries it. A
 *   retry re-sends to every pod, which is harmless: dropping a tag twice is
 *   the same as dropping it once.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { CmsRevalidationRequestSchema, CMS_SIGNATURE_HEADER } from '@jeiger/contracts';
import { signCmsRevalidation } from '@jeiger/contracts/cms-crypto';

import { EnvService } from '../../../env/env.service.js';
import {
  CMS_REVALIDATION_TRANSPORT,
  type CmsRevalidationTransport,
} from './cms-revalidation.transport.js';

export type RevalidationOutcome =
  { readonly pushed: number } | { readonly skipped: 'unconfigured' | 'no_secret' };

export class RevalidationFailedError extends Error {
  constructor(failures: readonly string[], total: number) {
    super(
      `revalidation reached ${String(total - failures.length)} of ${String(total)} addresses: ` +
        failures.join('; '),
    );
    this.name = 'RevalidationFailedError';
  }
}

@Injectable()
export class CmsRevalidationPusher {
  private readonly logger = new Logger(CmsRevalidationPusher.name);

  constructor(
    private readonly env: EnvService,
    @Inject(CMS_REVALIDATION_TRANSPORT) private readonly transport: CmsRevalidationTransport,
  ) {}

  async push(tags: readonly string[], now: Date = new Date()): Promise<RevalidationOutcome> {
    const target = this.env.optional('CMS_REVALIDATE_URL');
    if (target === undefined) {
      this.logger.debug(`no CMS_REVALIDATE_URL; ${tags.join(', ')} left to expire on its own`);
      return { skipped: 'unconfigured' };
    }
    const secret = this.env.optional('CMS_REVALIDATE_SECRET');
    if (secret === undefined) {
      this.logger.error(
        'CMS_REVALIDATE_URL is set but CMS_REVALIDATE_SECRET is not; nothing was pushed',
      );
      return { skipped: 'no_secret' };
    }

    const body = JSON.stringify(CmsRevalidationRequestSchema.parse({ tags: [...tags] }));
    const headers = { [CMS_SIGNATURE_HEADER]: signCmsRevalidation(secret, body, now) };
    const url = new URL(target);
    const addresses = await this.transport.resolve(url.hostname.replace(/^\[|\]$/gu, ''));
    if (addresses.length === 0) throw new RevalidationFailedError(['no address'], 0);

    const results = await Promise.allSettled(
      addresses.map(async (address) => {
        const status = await this.transport.post(url, address, body, headers);
        if (status < 200 || status >= 300) {
          throw new Error(`${address.address} answered ${String(status)}`);
        }
      }),
    );
    const failures = results.flatMap((result, index) =>
      result.status === 'rejected'
        ? [
            `${addresses[index]?.address ?? '?'}: ${
              result.reason instanceof Error ? result.reason.message : 'failed'
            }`,
          ]
        : [],
    );
    if (failures.length > 0) throw new RevalidationFailedError(failures, addresses.length);

    this.logger.log(`revalidated ${tags.join(', ')} on ${String(addresses.length)} address(es)`);
    return { pushed: addresses.length };
  }
}
