/**
 * §25 row 2's "feed reach, email promotion" (P82 · `PAGE-1`; ADR-090 §3).
 *
 * A published post reaches the accounts that chose to follow the listing. One
 * page of followers per job, each page self-enqueuing the next — the
 * `AdsProcessor` shape — because a listing's followers are unbounded and
 * nothing about publishing should wait on them.
 *
 * ## One trigger per page, not one per recipient
 *
 * P60's "one trigger per recipient" rule is about **a message whose sentence
 * differs per recipient** (an RPS countdown says a different number of minutes
 * to each seat). A post promotion says the same thing to everyone, so the
 * governing precedent is `EventService.announce`: a batch of recipients, one
 * trigger, and an idempotency key carrying the **page index** — not the cursor,
 * which shifts between attempts and would let a retry re-send.
 *
 * ## Nothing is emailed yet, and the log says so
 *
 * The template catalogues `email`, and the engine will not use it: PRD §12 q247
 * — the notification engine sends email and SMS only to addresses the *trigger*
 * supplies, and no port resolves an account's own address for another module.
 * So a `{ userId }` recipient gets push and inbox, the dispatcher writes a
 * `no_address` refusal for the email, and "why did this follower not get an
 * email?" is answerable from `notification_log` rather than from this file.
 * The day q247 is answered, this needs no change.
 *
 * ## A failed read fails the job
 *
 * `FOLLOWER_AUDIENCE` throws rather than answering an empty page, and this does
 * not catch it: a promotion that silently reached nobody and recorded itself as
 * done is worse than one that retries. A *trigger* that fails is different —
 * the post is live, and the engine has its own retries.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { ConfigStore } from '../../config/config-store.service.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import {
  FOLLOWER_AUDIENCE,
  type FollowerAudiencePort,
} from '../../social/follows/follower-audience.port.js';
import { BusinessService } from '../listing/business.service.js';
import { promoteKey, type PostPromoteJob } from './business-post.jobs.js';
import { BusinessPostStore } from './business-post.store.js';

/** What one page did, for the processor's log line and the next job. */
export interface PromotionPageResult {
  readonly addressed: number;
  readonly next: PostPromoteJob | null;
}

@Injectable()
export class BusinessPostPromotionService {
  private readonly logger = new Logger(BusinessPostPromotionService.name);

  constructor(
    private readonly store: BusinessPostStore,
    private readonly businesses: BusinessService,
    private readonly config: ConfigStore,
    private readonly notifications: NotificationsService,
    // Absent in the indexer, which has no `SocialModule` and promotes nothing.
    @Optional()
    @Inject(FOLLOWER_AUDIENCE)
    private readonly followers: FollowerAudiencePort | null = null,
  ) {}

  /**
   * Address one page of followers.
   *
   * Returns the next job when the walk continues, so the processor enqueues it
   * rather than this service reaching for the queue it does not own.
   */
  async promotePage(job: PostPromoteJob): Promise<PromotionPageResult> {
    if (this.followers === null) {
      this.logger.warn('no FOLLOWER_AUDIENCE in this process; the promotion cannot run here');
      return { addressed: 0, next: null };
    }

    const post = await this.store.find(job.postId);
    if (post === null) return { addressed: 0, next: null };
    // A post taken down or expired between pages stops the walk: the rest of
    // its followers would be told about a page that no longer shows it.
    if (post.status !== 'published') {
      this.logger.debug(`post ${post.id} is ${post.status}; stopping the promotion`);
      return { addressed: 0, next: null };
    }

    const listing = await this.businesses.getByIdOrSlug(post.businessId).catch(() => undefined);
    if (listing === undefined) return { addressed: 0, next: null };

    const context = await this.businesses.configContext(listing.locationId);
    const [pageSize, maxRecipients] = await Promise.all([
      this.config.get('business.post_promotion_page_size', context),
      this.config.get('business.post_promotion_max_recipients', context),
    ]);

    const remaining = maxRecipients - job.sent;
    if (remaining <= 0) {
      this.logger.log(
        `post ${post.id} reached the ${String(maxRecipients)}-follower ceiling; ` +
          'the rest are recorded, not notified',
      );
      await this.recordReach(post.id, job.sent);
      return { addressed: 0, next: null };
    }

    const page = await this.followers.followerPage(
      'business',
      post.businessId,
      job.cursor,
      Math.min(pageSize, remaining),
    );

    if (page.ids.length > 0) {
      try {
        await this.notifications.trigger({
          templateKey: 'business.post_published',
          recipients: page.ids.map((userId) => ({ userId })),
          variables: {
            businessName: listing.name,
            title: post.title,
            kind: post.kind,
            postId: post.id,
            // The two halves of the deep link's path. Never a whole URL:
            // `DeepLinkTemplateSchema` reads one of those as no link at all
            // (PRD §12 q541), and the template is
            // `BUSINESS_POST_DEEP_LINK_TEMPLATE`.
            businessSlug: listing.slug,
          },
          idempotencyKey: promoteKey(post.id, job.page),
        });
      } catch (error) {
        // The post is live and the engine retries its own work; a lost page is
        // a promotion that under-reached, not a post that failed.
        this.logger.warn(
          `could not trigger page ${String(job.page)} of post ${post.id}: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }

    const sent = job.sent + page.ids.length;
    await this.recordReach(post.id, sent);

    const next: PostPromoteJob | null =
      page.nextCursor === null || sent >= maxRecipients
        ? null
        : { postId: post.id, cursor: page.nextCursor, page: job.page + 1, sent };

    return { addressed: page.ids.length, next };
  }

  /** How many the promotion actually addressed. Never fails the page. */
  private async recordReach(postId: string, sent: number): Promise<void> {
    try {
      await this.store.update(postId, { promotedCount: sent });
    } catch (error) {
      this.logger.warn(
        `could not record the reach of post ${postId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
