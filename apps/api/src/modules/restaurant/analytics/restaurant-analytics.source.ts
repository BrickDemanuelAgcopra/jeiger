/**
 * `restaurant`'s figures for §34 (P89 · `ANA-1`): reservations made and the
 * covers they booked, waitlist joins, and events booked with the business as
 * their venue — per business, sliced by where the booking came from.
 *
 * A reservation counts on the day it was **made** (`created_at`), not the day
 * it is for: the dashboard's question is "how many bookings did we take",
 * and a Saturday booked on Monday would otherwise appear in the future. The
 * `source` column (app, link, host, kiosk, partner) is §34's traffic source for
 * a restaurant.
 *
 * P97b · `RST-2` adds the Guest Manager's usage and its traffic attribution:
 * reservations made through a booking link, sliced by the channel the link was
 * posted to (`reservation_links.source`: Google, Instagram, the website…);
 * parties seated on the floor by kind and the covers they brought; to-go
 * orders taken; and texts, by direction (`type`: `out`, `in`). Each counts on
 * the day it happened — a seating when it sat down, an order when it was taken.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

interface SourcedRow {
  business_id: string;
  source: string;
  value: string;
}

const sourced = (rows: readonly SourcedRow[]) =>
  rows.map((row) => ({
    subjects: { business: row.business_id },
    dims: { source: row.source },
    value: row.value,
  }));

/** A row counted by kind (a seating's party, a text's direction), for the `type` dimension. */
const typed = (rows: readonly { business_id: string; type: string; value: string }[]) =>
  rows.map((row) => ({
    subjects: { business: row.business_id },
    dims: { type: row.type },
    value: row.value,
  }));

@Injectable()
export class RestaurantAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'restaurant',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const window = [from, until];
    const [reservations, waitlist, venue, links, seatings, toGo, texts] = await Promise.all([
      this.dataSource.query<(SourcedRow & { covers: string })[]>(
        `SELECT business_id, source, count(*) AS value, SUM(party_size) AS covers
           FROM reservations
          WHERE created_at >= $1 AND created_at < $2
          GROUP BY business_id, source`,
        window,
      ),
      this.dataSource.query<SourcedRow[]>(
        `SELECT business_id, source, count(*) AS value
           FROM waitlist_parties
          WHERE joined_at >= $1 AND joined_at < $2
          GROUP BY business_id, source`,
        window,
      ),
      this.dataSource.query<{ business_id: string; value: string }[]>(
        `SELECT business_id, count(*) AS value
           FROM venue_bookings
          WHERE created_at >= $1 AND created_at < $2
          GROUP BY business_id`,
        window,
      ),
      this.dataSource.query<SourcedRow[]>(
        `SELECT r.business_id, l.source, count(*) AS value
           FROM reservations r
           JOIN reservation_links l ON l.id = r.link_id
          WHERE r.created_at >= $1 AND r.created_at < $2
          GROUP BY r.business_id, l.source`,
        window,
      ),
      this.dataSource.query<{ business_id: string; type: string; value: string; covers: string }[]>(
        `SELECT business_id, party_kind AS type, count(*) AS value, SUM(party_size) AS covers
           FROM table_seatings
          WHERE seated_at >= $1 AND seated_at < $2
          GROUP BY business_id, party_kind`,
        window,
      ),
      this.dataSource.query<{ business_id: string; value: string }[]>(
        `SELECT business_id, count(*) AS value
           FROM to_go_orders
          WHERE created_at >= $1 AND created_at < $2
          GROUP BY business_id`,
        window,
      ),
      this.dataSource.query<{ business_id: string; type: string; value: string }[]>(
        `SELECT business_id, direction AS type, count(*) AS value
           FROM guest_texts
          WHERE created_at >= $1 AND created_at < $2
          GROUP BY business_id, direction`,
        window,
      ),
    ]);
    return [
      ...analyticsFactsOf('restaurant.reservations', sourced(reservations)),
      ...analyticsFactsOf(
        'restaurant.covers',
        reservations.map((row) => ({ subjects: { business: row.business_id }, value: row.covers })),
      ),
      ...analyticsFactsOf('restaurant.waitlist_joins', sourced(waitlist)),
      ...analyticsFactsOf(
        'restaurant.venue_bookings',
        venue.map((row) => ({ subjects: { business: row.business_id }, value: row.value })),
      ),
      ...analyticsFactsOf('restaurant.link_reservations', sourced(links)),
      ...analyticsFactsOf('restaurant.seatings', typed(seatings)),
      ...analyticsFactsOf(
        'restaurant.seated_covers',
        seatings.map((row) => ({ subjects: { business: row.business_id }, value: row.covers })),
      ),
      ...analyticsFactsOf(
        'restaurant.to_go_orders',
        toGo.map((row) => ({ subjects: { business: row.business_id }, value: row.value })),
      ),
      ...analyticsFactsOf('restaurant.guest_texts', typed(texts)),
    ];
  }
}
