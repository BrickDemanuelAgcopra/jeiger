/** `PUBLIC_EVENTS`' implementation — see the port for the contract. */

import { Injectable, Optional } from '@nestjs/common';
import {
  UNINDEXED_EVENT_TYPES,
  type CurrencyCode,
  type EventStatus,
  type PublicApiEvent,
} from '@jeiger/contracts';

import { EventAccess } from '../access/event-access.service.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventStore } from '../event.store.js';
import { EventVisibilityStore } from '../visibility/event-visibility.store.js';
import type {
  PublicEventsPage,
  PublicEventsPort,
  PublicEventsQuery,
} from './public-events.port.js';

/** What an integrator may page through: live events and the ones called off. */
const PUBLIC_API_EVENT_STATUSES: readonly EventStatus[] = ['published', 'cancelled'];

@Injectable()
export class PublicEventsSource implements PublicEventsPort {
  constructor(
    private readonly store: EventStore,
    private readonly access: EventAccess,
    // TASK-258b: unlisted and private events are not in the public list.
    @Optional() private readonly visibility?: EventVisibilityStore,
  ) {}

  async get(id: string): Promise<PublicApiEvent | null> {
    const row = await this.store.findById(id);
    if (row === undefined || !PUBLIC_API_EVENT_STATUSES.includes(row.status)) return null;
    return (await this.access.canView(null, row)) ? toPublicEvent(row) : null;
  }

  async list(query: PublicEventsQuery): Promise<PublicEventsPage> {
    const rows = await this.store.publicPage({
      ...query,
      limit: query.limit + 1,
      statuses: PUBLIC_API_EVENT_STATUSES,
      excludedTypes: UNINDEXED_EVENT_TYPES,
    });
    const page = rows.slice(0, query.limit);
    const visible = await Promise.all(page.map(async (row) => this.access.canView(null, row)));
    const unlisted =
      (await this.visibility?.unlistedAmong(page.map((row) => row.id))) ?? new Set<string>();
    return {
      items: page
        .filter((row, index) => visible[index] === true && !unlisted.has(row.id))
        .map(toPublicEvent),
      nextAfter: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}

function toPublicEvent(row: EventRow): PublicApiEvent {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    title: row.title,
    description: row.description,
    startsAt: row.startsAt?.toISOString() ?? null,
    durationMin: row.durationMin,
    timezone: row.timezone,
    format: row.format,
    isPaid: row.isPaid,
    venueBusinessId: row.venueBusinessId,
    locationId: row.locationId,
    address: row.address,
    categoryId: row.categoryId,
    groupId: row.groupId,
    seriesId: row.seriesId,
    currency: row.currency as CurrencyCode,
    estimatedCostMinor: row.estimatedCostMinor === null ? null : Number(row.estimatedCostMinor),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}
