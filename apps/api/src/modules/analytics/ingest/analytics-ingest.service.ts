/**
 * The client half of the event stream (P89 · `ANA-1`; feature map §34's page
 * views, website clicks, calls and directions).
 *
 * The server never sees a visitor read a business page or tap its phone
 * number, so the surface reports it. What a surface may report is the closed
 * `CLIENT_ANALYTICS_EVENTS` list; everything identifying is left out on
 * purpose:
 *
 * - **no account** — even on a signed-in request. A page view with an account
 *   on it is a browsing history (PRD §12 q67, ADR-115 §2);
 * - **no time from the client** — the server stamps receipt, so a batch cannot
 *   backdate a week of views into a day nobody will recompute (q711);
 * - **no region from the client** — the country the edge placed the request in,
 *   or none;
 * - **no referrer URL** — a `source` from `TRAFFIC_SOURCES` instead.
 *
 * An id that names no business is not checked here: the rollup counts it under
 * a subject no dashboard reads, and the throttle bounds how many a caller can
 * send. Checking every id against `modules/business` would put a database read
 * on a beacon for the benefit of a count nobody sees.
 */

import { Injectable } from '@nestjs/common';
import {
  CLIENT_ANALYTICS_EVENTS,
  regionOrNull,
  type AnalyticsBatch,
  type ClientPlatform,
} from '@jeiger/contracts';

import { AnalyticsEventsService } from '../analytics-events.service.js';

export interface IngestContext {
  /** The country the edge resolved, never one the client asserted. */
  readonly country: string | undefined;
  readonly platform: ClientPlatform | undefined;
}

@Injectable()
export class AnalyticsIngestService {
  constructor(private readonly events: AnalyticsEventsService) {}

  /** Record a batch. `record` never throws, so every event is accepted once it is valid. */
  async ingest(
    batch: AnalyticsBatch,
    context: IngestContext,
    now: Date = new Date(),
  ): Promise<{ accepted: number }> {
    const region = regionOrNull(context.country);
    await Promise.all(
      batch.events.map(async (event) =>
        this.events.record({
          type: event.type,
          entityType: CLIENT_ANALYTICS_EVENTS[event.type].entityType,
          entityId: event.entityId,
          region,
          properties: {
            ...(event.source === undefined ? {} : { source: event.source }),
            ...(context.platform === undefined ? {} : { platform: context.platform }),
          },
          at: now,
        }),
      ),
    );
    return { accepted: batch.events.length };
  }
}
