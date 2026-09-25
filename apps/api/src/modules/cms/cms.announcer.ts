/**
 * What the CMS tells the rest of JEIGER once a change has **committed**
 * (P90 · `CMS-1`; ADR-116 §4). Called after the transaction, never inside it,
 * so a rolled-back publish announces nothing and revalidates nothing.
 *
 * - `cms.published` — ids, type, key, action, version and the cache tags;
 * - the `cms` queue's `revalidate` job — the push that drops those tags on
 *   every consumer-web pod (`CmsJobsModule`, in `api-worker`);
 * - `legal.accepted` — which account accepted which version.
 *
 * Best-effort, like every announcer here: a change that committed is not
 * undone because Redis blinked. A lost revalidation costs a page that stays
 * stale until the web's own `cacheLife` expires, and is logged as an error.
 */

import { Injectable, Logger } from '@nestjs/common';
import { cmsCacheTagsFor, type CmsDocumentType, type LegalDocumentKind } from '@jeiger/contracts';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { CMS_QUEUE, CMS_REVALIDATE_JOB } from './cms.constants.js';

export type CmsChange = 'published' | 'unpublished' | 'deleted';

@Injectable()
export class CmsAnnouncer {
  private readonly logger = new Logger(CmsAnnouncer.name);

  constructor(
    private readonly events: EventBusPublisher,
    private readonly queues: QueueService,
  ) {}

  /** A document's live state changed: announce it and push the revalidation. */
  async changed(
    document: { readonly id: string; readonly type: CmsDocumentType; readonly key: string },
    action: CmsChange,
    version: number | null,
    actorId: string,
  ): Promise<void> {
    const tags = cmsCacheTagsFor(document.type, document.key);
    await Promise.all([
      this.safely(`revalidate ${tags.join(', ')}`, () =>
        this.queues.add(CMS_QUEUE, CMS_REVALIDATE_JOB, { tags }),
      ),
      this.safely(`cms.published(${action}) for ${document.id}`, () =>
        this.events.publish({
          name: 'cms.published',
          actor: { type: 'admin', id: actorId },
          subject: { type: 'cms_document', id: document.id },
          payload: { type: document.type, key: document.key, action, version, tags },
        }),
      ),
    ]);
  }

  async accepted(
    acceptance: { readonly id: string; readonly userId: string },
    kind: LegalDocumentKind,
    version: number,
  ): Promise<void> {
    await this.safely(`legal.accepted for ${acceptance.id}`, () =>
      this.events.publish({
        name: 'legal.accepted',
        actor: { type: 'user', id: acceptance.userId },
        subject: { type: 'legal_acceptance', id: acceptance.id },
        payload: { userId: acceptance.userId, kind, version },
      }),
    );
  }

  private async safely(what: string, run: () => Promise<unknown>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.logger.error(
        `could not ${what}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}
