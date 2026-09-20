/**
 * `trust.action` → a removed business post or portfolio album (`TS-2`,
 * `PAGE-1`; P82 · TASK-082a).
 *
 * The `EventCommentEnforcementListener` shape: `remove_content` is a
 * `DELEGATED_ACTION`, the content a case names is a row some other module owns,
 * and for `business_post` and `portfolio_album` that module is this one.
 *
 * **There is no business-facing report queue, and that is the design.** P50's
 * "report with a second reader" exists because an event comment is reported to
 * Trust & Safety *and* to the organizer — a party distinct from both the
 * reporter and the platform. Here the author **is** the business, so a queue on
 * the business's own console would be handing the accused the complaints.
 * Reports go through `POST /reports` like every other client report, the case
 * is Trust & Safety's, and this listener is the only thing the business module
 * needs.
 *
 * **Idempotent**: a row already removed is left as it is, which is what a
 * redelivery produces. Nothing is rethrown — a throw would redeliver for ever
 * behind a failure that will not change.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { PortfolioService } from '../portfolio/portfolio.service.js';
import { BusinessPostService } from './business-post.service.js';

interface TrustActionPayload {
  readonly action?: unknown;
  readonly targetType?: unknown;
  readonly targetId?: unknown;
  readonly actorId?: unknown;
  readonly reason?: unknown;
}

@Injectable()
export class BusinessPageEnforcementListener {
  private readonly logger = new Logger(BusinessPageEnforcementListener.name);

  constructor(
    private readonly posts: BusinessPostService,
    private readonly portfolio: PortfolioService,
  ) {}

  @OnDomainEvent('trust.action')
  async handle(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as TrustActionPayload;
    if (payload.action !== 'remove_content') return;
    const targetType = payload.targetType;
    if (targetType !== 'business_post' && targetType !== 'portfolio_album') return;

    if (typeof payload.targetId !== 'string') {
      this.logger.error(`trust.action remove_content named no ${targetType}; not applied`);
      return;
    }

    const reason = typeof payload.reason === 'string' ? payload.reason : 'Trust & Safety decision';
    const moderatorId = typeof payload.actorId === 'string' ? payload.actorId : null;

    try {
      const removed =
        targetType === 'business_post'
          ? await this.posts.remove(payload.targetId, reason, moderatorId)
          : await this.portfolio.remove(payload.targetId, reason, moderatorId);
      this.logger.log(
        removed
          ? `${targetType} ${payload.targetId} removed on a Trust & Safety decision`
          : `${targetType} ${payload.targetId} was already removed or no longer exists`,
      );
    } catch (error) {
      this.logger.error(
        `could not remove ${targetType} ${payload.targetId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
