/**
 * `gift.updated` → the gift's purchase applied to affiliate attribution
 * (TASK-106c · `MON-4`).
 *
 * Registered only in `api-worker` (`AffiliatesJobsModule`): a consumer group is
 * shared by class across processes, so one process is enough, and the worker
 * is where the gift sweep that refunds at expiry already runs. A throw is
 * redelivered; every "no" is logged at debug and acknowledged.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import {
  AffiliateConversionsService,
  type GiftReconciliation,
} from './affiliate-conversions.service.js';

@Injectable()
export class AffiliateGiftsListener {
  private readonly logger = new Logger(AffiliateGiftsListener.name);

  constructor(private readonly conversions: AffiliateConversionsService) {}

  @OnDomainEvent('gift.updated')
  async onGift(envelope: DomainEventEnvelope): Promise<GiftReconciliation> {
    const result = await this.conversions.onGiftEvent(envelope);
    if (result.outcome === 'ignored') {
      if (result.why !== 'no_click') {
        this.logger.debug(`gift event ${envelope.id}: no attribution change (${result.why})`);
      }
    } else {
      this.logger.log(`affiliate conversion ${result.conversionId} ${result.outcome}`);
    }
    return result;
  }
}
