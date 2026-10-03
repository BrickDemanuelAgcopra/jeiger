/**
 * Every owning module's analytics source (P89 · `ANA-1`) — the mapping half.
 *
 * Each source is one or a few grouped queries over its own tables, then
 * `analyticsFactsOf`. Here each is handed canned rows (routed by the table its
 * SQL reads) and must register under its catalogue name, bind the day's
 * window, and turn the rows into the facts the catalogue expects — every one of
 * which `validateSourceFacts` must accept, so a source cannot write a figure it
 * would then have dropped. That the SQL itself runs against the real schema is
 * `analytics.integration.test.ts`'s job.
 */

import type { AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { AdsAnalyticsSource } from '../../../src/modules/ads/analytics/ads-analytics.source.js';
import { AiAnalyticsSource } from '../../../src/modules/ai/analytics/ai-analytics.source.js';
import {
  AnalyticsSourceRegistry,
  validateSourceFacts,
  type AnalyticsContributorName,
} from '../../../src/modules/analytics/sources/analytics-source.registry.js';
import { BusinessAnalyticsSource } from '../../../src/modules/business/analytics/business-analytics.source.js';
import { CommerceAnalyticsSource } from '../../../src/modules/commerce/analytics/commerce-analytics.source.js';
import { ContentAnalyticsSource } from '../../../src/modules/content/analytics/content-analytics.source.js';
import { DatingAnalyticsSource } from '../../../src/modules/dating/analytics/dating-analytics.source.js';
import { EventAnalyticsSource } from '../../../src/modules/event/analytics/event-analytics.source.js';
import { GameAnalyticsSource } from '../../../src/modules/game/analytics/game-analytics.source.js';
import { GroupAnalyticsSource } from '../../../src/modules/group/analytics/group-analytics.source.js';
import { IdentityAnalyticsSource } from '../../../src/modules/identity/analytics/identity-analytics.source.js';
import { RestaurantAnalyticsSource } from '../../../src/modules/restaurant/analytics/restaurant-analytics.source.js';
import { RsvpAnalyticsSource } from '../../../src/modules/rsvp/analytics/rsvp-analytics.source.js';
import { ServicesAnalyticsSource } from '../../../src/modules/services/analytics/services-analytics.source.js';
import { SocialAnalyticsSource } from '../../../src/modules/social/analytics/social-analytics.source.js';
import { TrustAnalyticsSource } from '../../../src/modules/trust/analytics/trust-analytics.source.js';

const FROM = new Date('2026-09-20T00:00:00.000Z');
const UNTIL = new Date('2026-09-21T00:00:00.000Z');
const BIZ = '00000000-0000-4000-8000-0000000000b1';
const GROUP = '00000000-0000-4000-8000-0000000000c1';
const PRODUCT = '00000000-0000-4000-8000-0000000000d1';
const PLAN = '00000000-0000-4000-8000-0000000000e1';
const NETWORK = '00000000-0000-4000-8000-0000000000f1';
const OTHER_NETWORK = '00000000-0000-4000-8000-0000000000f2';
const LONE_GROUP = '00000000-0000-4000-8000-0000000000c2';

/** `NETWORK_ANALYTICS`: GROUP is in NETWORK that day; LONE_GROUP in none. */
/** An event module that knows no event: no gift finds a group. */
const noEvents = { factsFor: async () => undefined } as never;

function networksPort() {
  const asked: [Date, Date][] = [];
  return {
    asked,
    port: {
      networksOfGroupsDuring: async (from: Date, until: Date) => {
        asked.push([from, until]);
        return new Map([[GROUP, NETWORK]]);
      },
    },
  };
}

/** Canned rows chosen by a regular expression over the SQL. */
function fakeDataSource(routes: readonly [RegExp, unknown[]][]) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const dataSource = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const route = routes.find(([pattern]) => pattern.test(sql));
      return route?.[1] ?? [];
    },
  } as unknown as DataSource;
  return { dataSource, calls };
}

interface Registered {
  facts: AnalyticsFactDraft[];
  calls: { sql: string; params: unknown[] }[];
}

async function run(
  name: AnalyticsContributorName,
  build: (registry: AnalyticsSourceRegistry, dataSource: DataSource) => { onModuleInit(): void },
  routes: readonly [RegExp, unknown[]][],
): Promise<Registered> {
  const registry = new AnalyticsSourceRegistry();
  const { dataSource, calls } = fakeDataSource(routes);
  build(registry, dataSource).onModuleInit();
  const source = registry.get(name);
  expect(source, `${name} registered`).toBeDefined();
  const facts = [...(await source!.factsFor(FROM, UNTIL))];
  const { rejected } = validateSourceFacts(name, facts);
  expect(rejected, `${name} writes only its own figures`).toEqual([]);
  return { facts, calls };
}

const valueOf = (
  facts: readonly AnalyticsFactDraft[],
  metric: string,
  where: Partial<AnalyticsFactDraft> = {},
): number | undefined =>
  facts.find(
    (fact) =>
      fact.metric === metric &&
      fact.subjectId === (where.subjectId ?? null) &&
      fact.dimKey === (where.dimKey ?? '') &&
      fact.dimValue === (where.dimValue ?? '') &&
      (where.currency === undefined || fact.currency === where.currency),
  )?.value;

const row = (business: string | null, placement: string) => ({
  business_id: business,
  placement,
  currency: 'GBP',
  impressions: '100',
  clicks: '4',
  invalid_clicks: '1',
  leads: '1',
  conversions: '0',
  spend_minor: '250',
});

describe('analytics sources', () => {
  it('identity: new accounts by country and type, and the accounts that existed', async () => {
    const { facts, calls } = await run(
      'identity',
      (registry, dataSource) => new IdentityAnalyticsSource(registry, dataSource),
      [
        [
          /GROUP BY country, user_type/u,
          [
            { country: 'GB', user_type: 'consumer', value: '3' },
            { country: null, user_type: 'business', value: '1' },
          ],
        ],
        [/deleted_at/u, [{ value: '120' }]],
      ],
    );
    expect(valueOf(facts, 'users.registered')).toBe(4);
    expect(valueOf(facts, 'users.registered', { dimKey: 'region', dimValue: 'GB' })).toBe(3);
    expect(valueOf(facts, 'users.registered', { dimKey: 'type', dimValue: 'business' })).toBe(1);
    expect(valueOf(facts, 'users.total')).toBe(120);
    expect(calls[0]?.params).toEqual([FROM, UNTIL]);
    expect(calls[1]?.params).toEqual([UNTIL]);
  });

  it('business: product counters for the product, its business and the platform by category', async () => {
    const { facts, calls } = await run(
      'business',
      (registry, dataSource) => new BusinessAnalyticsSource(registry, dataSource),
      [
        [
          /product_stats_daily/u,
          [
            {
              product_id: PRODUCT,
              business_id: BIZ,
              category_id: GROUP,
              likes: '5',
              wishlists: '2',
              rates: '1',
              gifts: '0',
              create_events: '1',
              shares: '0',
              visits: '7',
            },
          ],
        ],
      ],
    );
    expect(calls[0]?.params).toEqual(['2026-09-20']);
    expect(valueOf(facts, 'product.likes', { subjectId: PRODUCT })).toBe(5);
    expect(valueOf(facts, 'product.likes', { subjectId: BIZ })).toBe(5);
    expect(valueOf(facts, 'product.visits', { dimKey: 'category', dimValue: GROUP })).toBe(7);
    expect(valueOf(facts, 'product.gifts')).toBeUndefined();
  });

  it('ads: counts and spend per business and placement, an organizer boost on the platform only', async () => {
    const { facts } = await run(
      'ads',
      (registry, dataSource) => new AdsAnalyticsSource(registry, dataSource),
      [[/ad_daily_stats/u, [row(BIZ, 'search'), row(null, 'event_page')]]],
    );
    expect(valueOf(facts, 'ads.clicks', { subjectId: BIZ })).toBe(4);
    expect(valueOf(facts, 'ads.clicks')).toBe(8);
    expect(valueOf(facts, 'ads.spend', { subjectId: BIZ, currency: 'GBP' })).toBe(250);
    expect(valueOf(facts, 'ads.impressions', { dimKey: 'type', dimValue: 'event_page' })).toBe(100);
  });

  it('services: leads, quotes, answers and their minutes per business', async () => {
    const { facts } = await run(
      'services',
      (registry, dataSource) => new ServicesAnalyticsSource(registry, dataSource),
      [
        [/first_response_at >= \$1/u, [{ business_id: BIZ, value: '2', minutes: '45' }]],
        [/FROM service_leads/u, [{ business_id: BIZ, value: '3' }]],
        [/FROM service_quotes/u, [{ business_id: BIZ, value: '1' }]],
      ],
    );
    expect(valueOf(facts, 'services.leads', { subjectId: BIZ })).toBe(3);
    expect(valueOf(facts, 'services.quotes', { subjectId: BIZ })).toBe(1);
    expect(valueOf(facts, 'services.first_responses', { subjectId: BIZ })).toBe(2);
    expect(valueOf(facts, 'services.response_minutes', { subjectId: BIZ })).toBe(45);
  });

  it('restaurant: bookings, covers and waitlist joins by source, and venue bookings', async () => {
    const { facts } = await run(
      'restaurant',
      (registry, dataSource) => new RestaurantAnalyticsSource(registry, dataSource),
      [
        [/FROM reservations/u, [{ business_id: BIZ, source: 'link', value: '2', covers: '7' }]],
        [/FROM waitlist_parties/u, [{ business_id: BIZ, source: 'kiosk', value: '4' }]],
        [/FROM venue_bookings/u, [{ business_id: BIZ, value: '1' }]],
      ],
    );
    expect(
      valueOf(facts, 'restaurant.reservations', {
        subjectId: BIZ,
        dimKey: 'source',
        dimValue: 'link',
      }),
    ).toBe(2);
    expect(valueOf(facts, 'restaurant.covers', { subjectId: BIZ })).toBe(7);
    expect(
      valueOf(facts, 'restaurant.waitlist_joins', { dimKey: 'source', dimValue: 'kiosk' }),
    ).toBe(4);
    expect(valueOf(facts, 'restaurant.venue_bookings', { subjectId: BIZ })).toBe(1);
  });

  it('social: conversations by kind, and a business’s customer threads', async () => {
    const { facts } = await run(
      'social',
      (registry, dataSource) => new SocialAnalyticsSource(registry, dataSource),
      [
        [
          /FROM conversations/u,
          [
            { kind: 'user_business', business_id: BIZ, value: '3' },
            { kind: 'direct', business_id: null, value: '9' },
          ],
        ],
      ],
    );
    expect(valueOf(facts, 'social.conversations')).toBe(12);
    expect(valueOf(facts, 'social.conversations', { dimKey: 'type', dimValue: 'direct' })).toBe(9);
    expect(valueOf(facts, 'social.business_threads', { subjectId: BIZ })).toBe(3);
    expect(valueOf(facts, 'social.business_threads')).toBe(3);
  });

  it('social: calls placed, answered, ended and their minutes — platform only, nobody named', async () => {
    const { facts, calls } = await run(
      'social',
      (registry, dataSource) => new SocialAnalyticsSource(registry, dataSource),
      [
        [
          /FROM calls\s+WHERE created_at/u,
          [
            { media: 'audio', country: 'CA', value: '5' },
            { media: 'video', country: 'CA', value: '2' },
            // No country from the edge: counted, with no region slice.
            { media: 'audio', country: null, value: '1' },
          ],
        ],
        [/FROM calls\s+WHERE answered_at/u, [{ media: 'audio', value: '4' }]],
        [
          /FROM calls\s+WHERE ended_at >= \$1 AND ended_at < \$2\s+GROUP BY end_reason/u,
          [
            { reason: 'hung_up', value: '4' },
            { reason: 'missed', value: '2' },
            { reason: 'busy', value: '1' },
          ],
        ],
        // 125 + 3,600 + 31 answered seconds that ended today: 62.6 minutes → 63.
        [/sum\(duration_seconds\)/u, [{ value: '3756' }]],
      ],
    );
    expect(valueOf(facts, 'calls.placed')).toBe(8);
    expect(valueOf(facts, 'calls.placed', { dimKey: 'type', dimValue: 'audio' })).toBe(6);
    expect(valueOf(facts, 'calls.placed', { dimKey: 'region', dimValue: 'CA' })).toBe(7);
    expect(valueOf(facts, 'calls.answered')).toBe(4);
    expect(valueOf(facts, 'calls.ended')).toBe(7);
    expect(valueOf(facts, 'calls.ended', { dimKey: 'type', dimValue: 'busy' })).toBe(1);
    expect(valueOf(facts, 'calls.minutes')).toBe(63);

    // Every fact is the platform's, and no query reads a party.
    expect(facts.filter((fact) => fact.metric.startsWith('calls.'))).not.toContainEqual(
      expect.objectContaining({ subjectType: expect.not.stringMatching(/^platform$/u) }),
    );
    for (const { sql } of calls.filter((call) => /FROM calls/u.test(call.sql))) {
      expect(sql).not.toMatch(/caller_id|callee_id|conversation_id/u);
    }
  });

  it('social: a day with no calls writes no call facts', async () => {
    const { facts } = await run(
      'social',
      (registry, dataSource) => new SocialAnalyticsSource(registry, dataSource),
      [[/sum\(duration_seconds\)/u, [{ value: null }]]],
    );
    expect(facts.filter((fact) => fact.metric.startsWith('calls.'))).toEqual([]);
  });

  it('group: groups created, joins, departures and the membership at the end of the day', async () => {
    const { facts, calls } = await run(
      'group',
      (registry, dataSource) => new GroupAnalyticsSource(registry, dataSource),
      [
        [
          /FULL JOIN at_start/u,
          [
            { network_id: NETWORK, members: '12', joined: '4', left_count: '1' },
            { network_id: OTHER_NETWORK, members: '0', joined: '0', left_count: '3' },
          ],
        ],
        [
          /count\(DISTINCT group_id\) AS value FROM network_groups/u,
          [{ network_id: NETWORK, value: '3' }],
        ],
        [/FROM groups/u, [{ value: '2' }]],
        [/joined_at >= \$1/u, [{ group_id: GROUP, value: '5' }]],
        [/updated_at >= \$1 AND updated_at < \$2/u, [{ group_id: GROUP, value: '1' }]],
        [/joined_at < \$1/u, [{ group_id: GROUP, value: '40' }]],
      ],
    );
    expect(valueOf(facts, 'groups.created')).toBe(2);
    expect(valueOf(facts, 'group.members_joined', { subjectId: GROUP })).toBe(5);
    expect(valueOf(facts, 'group.members_left', { subjectId: GROUP })).toBe(1);
    expect(valueOf(facts, 'group.members', { subjectId: GROUP })).toBe(40);
    expect(valueOf(facts, 'group.members')).toBeUndefined();

    // A Pro Network's figures are its own, over people — never a platform total.
    expect(valueOf(facts, 'network.members', { subjectId: NETWORK })).toBe(12);
    expect(valueOf(facts, 'network.members_joined', { subjectId: NETWORK })).toBe(4);
    expect(valueOf(facts, 'network.members_left', { subjectId: NETWORK })).toBe(1);
    expect(valueOf(facts, 'network.groups', { subjectId: NETWORK })).toBe(3);
    expect(valueOf(facts, 'network.members_left', { subjectId: OTHER_NETWORK })).toBe(3);
    expect(valueOf(facts, 'network.members', { subjectId: OTHER_NETWORK })).toBeUndefined();
    expect(valueOf(facts, 'network.members')).toBeUndefined();
    const members = calls.find((call) => call.sql.includes('FULL JOIN at_start'));
    expect(members?.params).toEqual([FROM, UNTIL]);
    const groups = calls.find((call) => call.sql.includes('count(DISTINCT group_id)'));
    expect(groups?.params).toEqual([UNTIL]);
  });

  it('event: created, published and cancelled by kind, per group and per network', async () => {
    const networks = networksPort();
    const { facts } = await run(
      'event',
      (registry, dataSource) => new EventAnalyticsSource(registry, dataSource, networks.port),
      [
        [
          /FROM events/u,
          [
            {
              group_id: GROUP,
              network_id: null,
              type: 'meetup',
              created: '2',
              published: '1',
              cancelled: '0',
            },
            {
              group_id: null,
              network_id: null,
              type: 'date',
              created: '3',
              published: '0',
              cancelled: '1',
            },
            // A network event names its network itself, whatever its home group is in.
            {
              group_id: LONE_GROUP,
              network_id: OTHER_NETWORK,
              type: 'network',
              created: '1',
              published: '1',
              cancelled: '0',
            },
            {
              group_id: LONE_GROUP,
              network_id: null,
              type: 'meetup',
              created: '7',
              published: '0',
              cancelled: '0',
            },
          ],
        ],
      ],
    );
    expect(networks.asked).toEqual([[FROM, UNTIL]]);
    expect(valueOf(facts, 'events.created', { subjectId: NETWORK })).toBe(2);
    expect(valueOf(facts, 'events.created', { subjectId: OTHER_NETWORK })).toBe(1);
    expect(
      valueOf(facts, 'events.created', {
        subjectId: OTHER_NETWORK,
        dimKey: 'type',
        dimValue: 'network',
      }),
    ).toBe(1);
    // LONE_GROUP's own meetups are in no network: counted for it and the platform only.
    expect(valueOf(facts, 'events.created', { subjectId: LONE_GROUP })).toBe(8);
    expect(
      facts.filter((fact) => fact.subjectType === 'network').map((fact) => fact.subjectId),
    ).not.toContain(null);
    expect(valueOf(facts, 'events.created')).toBe(13);
    expect(valueOf(facts, 'events.created', { subjectId: GROUP })).toBe(2);
    expect(valueOf(facts, 'events.cancelled', { dimKey: 'type', dimValue: 'date' })).toBe(1);
    expect(
      valueOf(facts, 'events.published', { subjectId: GROUP, dimKey: 'type', dimValue: 'meetup' }),
    ).toBe(1);
  });

  it('rsvp: going, attendance, waitlist and ticket sales per group and per network', async () => {
    const networks = networksPort();
    const { facts } = await run(
      'rsvp',
      (registry, dataSource) =>
        new RsvpAnalyticsSource(registry, dataSource, networks.port, noEvents),
      [
        [
          /first_going_at/u,
          [
            { group_id: GROUP, value: '6' },
            { group_id: LONE_GROUP, value: '9' },
            { group_id: null, value: '2' },
          ],
        ],
        [
          /attendance IS NOT NULL/u,
          [
            { group_id: GROUP, attendance: 'checked_in', value: '4' },
            { group_id: GROUP, attendance: 'no_show', value: '2' },
          ],
        ],
        [/event_waitlist_entries/u, [{ group_id: GROUP, value: '3' }]],
        [
          /event_ticket_orders/u,
          [{ group_id: GROUP, currency: 'EUR', value: '5', revenue: '12500' }],
        ],
      ],
    );
    expect(valueOf(facts, 'rsvp.going', { subjectId: GROUP })).toBe(6);
    expect(valueOf(facts, 'rsvp.check_ins', { subjectId: GROUP })).toBe(4);
    expect(valueOf(facts, 'rsvp.no_shows', { subjectId: GROUP })).toBe(2);
    expect(valueOf(facts, 'rsvp.waitlist_joins', { subjectId: GROUP })).toBe(3);
    expect(valueOf(facts, 'tickets.sold', { subjectId: GROUP })).toBe(5);
    expect(valueOf(facts, 'tickets.revenue', { subjectId: GROUP, currency: 'EUR' })).toBe(12_500);

    // GROUP is in NETWORK that day; LONE_GROUP and the group-less row are in none.
    expect(networks.asked).toEqual([[FROM, UNTIL]]);
    expect(valueOf(facts, 'rsvp.going')).toBe(17);
    expect(valueOf(facts, 'rsvp.going', { subjectId: NETWORK })).toBe(6);
    expect(valueOf(facts, 'rsvp.check_ins', { subjectId: NETWORK })).toBe(4);
    expect(valueOf(facts, 'rsvp.no_shows', { subjectId: NETWORK })).toBe(2);
    expect(valueOf(facts, 'rsvp.waitlist_joins', { subjectId: NETWORK })).toBe(3);
    // Tickets are not a network figure (the catalogue gives them no `network` subject).
    expect(
      facts.some((fact) => fact.metric.startsWith('tickets.') && fact.subjectType === 'network'),
    ).toBe(false);
  });

  it('rsvp: dues and gifts per group — face value, a gift’s group asked of its event', async () => {
    const asked: string[] = [];
    const events = {
      factsFor: async (eventId: string) => {
        asked.push(eventId);
        return eventId === 'e-gone' ? undefined : { groupId: eventId === 'e1' ? GROUP : null };
      },
    } as never;
    const { facts, calls } = await run(
      'rsvp',
      (registry, dataSource) =>
        new RsvpAnalyticsSource(registry, dataSource, networksPort().port, events),
      [
        [
          /member_dues_charges/u,
          [
            { group_id: GROUP, currency: 'GBP', value: '3', amount: '1500' },
            { group_id: LONE_GROUP, currency: 'EUR', value: '1', amount: '900' },
          ],
        ],
        [
          /member_dues_transitions/u,
          [
            { group_id: GROUP, to_status: 'past_due', value: '2' },
            { group_id: GROUP, to_status: 'lapsed', value: '1' },
          ],
        ],
        [
          /event_donations/u,
          [
            { event_id: 'e1', currency: 'GBP', value: '2', amount: '4000' },
            { event_id: 'e1', currency: 'EUR', value: '1', amount: '700' },
            { event_id: 'e2', currency: 'GBP', value: '1', amount: '100' },
            { event_id: 'e-gone', currency: 'GBP', value: '1', amount: '50' },
          ],
        ],
      ],
    );
    expect(valueOf(facts, 'dues.paid', { subjectId: GROUP })).toBe(3);
    expect(valueOf(facts, 'dues.collected', { subjectId: GROUP, currency: 'GBP' })).toBe(1500);
    expect(valueOf(facts, 'dues.collected', { subjectId: LONE_GROUP, currency: 'EUR' })).toBe(900);
    expect(valueOf(facts, 'dues.failed', { subjectId: GROUP })).toBe(2);
    expect(valueOf(facts, 'dues.lapsed', { subjectId: GROUP })).toBe(1);
    expect(valueOf(facts, 'dues.paid')).toBe(4);
    // e1 is GROUP's; e2 has no group and e-gone is no longer an event: the platform counts both.
    expect(valueOf(facts, 'donations.paid', { subjectId: GROUP })).toBe(3);
    expect(valueOf(facts, 'donations.raised', { subjectId: GROUP, currency: 'GBP' })).toBe(4000);
    expect(valueOf(facts, 'donations.raised', { subjectId: GROUP, currency: 'EUR' })).toBe(700);
    expect(valueOf(facts, 'donations.paid')).toBe(5);
    expect(valueOf(facts, 'donations.raised', { currency: 'GBP' })).toBe(4150);
    // One question per event, not per row.
    expect(asked.toSorted()).toEqual(['e-gone', 'e1', 'e2']);
    // Face value and the paid statuses, on the day paid — never the fee.
    const sql = calls.map((call) => call.sql).join(' ');
    expect(sql).toMatch(/SUM\(amount_minor\)/u);
    // A word boundary: the ticket query's `subtotal_minor` is not a total.
    expect(sql).not.toMatch(/\bfee_minor|\btotal_minor/u);
    expect(sql).toMatch(/to_status IN \('past_due', 'lapsed'\)/u);
  });

  it('content: reviews for the business or group reviewed, by what was reviewed', async () => {
    const { facts } = await run(
      'content',
      (registry, dataSource) => new ContentAnalyticsSource(registry, dataSource),
      [
        [
          /FROM reviews/u,
          [
            { entity_type: 'business', entity_id: BIZ, value: '2' },
            { entity_type: 'group', entity_id: GROUP, value: '1' },
            { entity_type: 'product', entity_id: PRODUCT, value: '4' },
          ],
        ],
      ],
    );
    expect(valueOf(facts, 'reviews.created')).toBe(7);
    expect(valueOf(facts, 'reviews.created', { subjectId: BIZ })).toBe(2);
    expect(valueOf(facts, 'reviews.created', { subjectId: GROUP })).toBe(1);
    expect(valueOf(facts, 'reviews.created', { dimKey: 'type', dimValue: 'product' })).toBe(4);
  });

  it('commerce: the ledger by stream, gifts, subscriptions and their MRR, consumables', async () => {
    const registry = new AnalyticsSourceRegistry();
    const { dataSource } = fakeDataSource([
      [
        /FROM transactions/u,
        [
          {
            stream: 'ticket_fee',
            region: 'GB',
            plan_id: null,
            surface: 'event_page',
            currency: 'GBP',
            gross: '10000',
            net: '500',
            refunded: '0',
          },
        ],
      ],
      [/FROM gifts/u, [{ business_id: BIZ, currency: 'GBP', value: '2', gmv: '3000' }]],
      [/created_at >= \$1 AND created_at < \$2 GROUP BY plan_id/u, [{ plan_id: PLAN, value: '1' }]],
      [/cancelled_at >= \$1/u, [{ plan_id: PLAN, value: '1' }]],
      // TASK-092f · four live rows billing six units (one of them per-group at three).
      [/created_at < \$1/u, [{ plan_id: PLAN, value: '4', units: '6' }]],
      [/wallet_ledger/u, [{ kind: 'superswipe', value: '6' }]],
    ]);
    const pricing = {
      priceFor: async () => ({ amount: 1200, currency: 'GBP', interval: 'annual' }),
    };
    new CommerceAnalyticsSource(registry, dataSource, pricing as never).onModuleInit();
    const facts = [...(await registry.get('commerce')!.factsFor(FROM, UNTIL))];
    expect(validateSourceFacts('commerce', facts).rejected).toEqual([]);

    expect(valueOf(facts, 'revenue.gross', { currency: 'GBP' })).toBe(10_000);
    expect(valueOf(facts, 'revenue.net', { dimKey: 'stream', dimValue: 'ticket_fee' })).toBe(500);
    expect(valueOf(facts, 'revenue.refunded')).toBeUndefined();
    expect(valueOf(facts, 'gifts.gmv', { subjectId: BIZ, currency: 'GBP' })).toBe(3000);
    expect(valueOf(facts, 'subscriptions.active', { dimKey: 'plan', dimValue: PLAN })).toBe(4);
    // Annual at 12.00 is 1.00 a month per unit; the rows bill six units (TASK-092f).
    expect(valueOf(facts, 'subscriptions.mrr', { currency: 'GBP' })).toBe(600);
    expect(
      valueOf(facts, 'consumables.purchased', { dimKey: 'type', dimValue: 'superswipe' }),
    ).toBe(6);
  });

  it('commerce: a lifetime plan carries no MRR', async () => {
    const registry = new AnalyticsSourceRegistry();
    const { dataSource } = fakeDataSource([[/created_at < \$1/u, [{ plan_id: PLAN, value: '4' }]]]);
    const pricing = {
      priceFor: async () => ({ amount: 9900, currency: 'GBP', interval: 'lifetime' }),
    };
    new CommerceAnalyticsSource(registry, dataSource, pricing as never).onModuleInit();
    const facts = [...(await registry.get('commerce')!.factsFor(FROM, UNTIL))];
    expect(facts.some((fact) => fact.metric === 'subscriptions.mrr')).toBe(false);
    expect(valueOf(facts, 'subscriptions.active')).toBe(4);
  });

  it('game: matches created, decided, forfeited and fallen back', async () => {
    const { facts } = await run(
      'game',
      (registry, dataSource) => new GameAnalyticsSource(registry, dataSource),
      [[/FROM rps_games/u, [{ created: '4', decided: '3', forfeits: '1', fallbacks: '0' }]]],
    );
    expect(valueOf(facts, 'rps.games_created')).toBe(4);
    expect(valueOf(facts, 'rps.games_decided')).toBe(3);
    expect(valueOf(facts, 'rps.forfeits')).toBe(1);
    expect(valueOf(facts, 'rps.fallbacks')).toBeUndefined();
  });

  it('trust: cases by queue, resolutions and detections by detector', async () => {
    const { facts } = await run(
      'trust',
      (registry, dataSource) => new TrustAnalyticsSource(registry, dataSource),
      [
        [/GROUP BY queue/u, [{ queue: 'content', value: '5' }]],
        [/resolved_at/u, [{ value: '2' }]],
        [/trust_detections/u, [{ detector: 'deception', value: '3' }]],
      ],
    );
    expect(valueOf(facts, 'trust.cases_opened', { dimKey: 'type', dimValue: 'content' })).toBe(5);
    expect(valueOf(facts, 'trust.cases_resolved')).toBe(2);
    expect(valueOf(facts, 'trust.detections', { dimKey: 'type', dimValue: 'deception' })).toBe(3);
  });

  it('ai: calls, failures and cost in its currency, by prompt', async () => {
    const { facts, calls } = await run(
      'ai',
      (registry, dataSource) => new AiAnalyticsSource(registry, dataSource),
      [
        [
          /ai_usage_daily/u,
          [{ prompt_key: 'lead.summary', currency: 'USD', calls: '10', errors: '1', cost: '2500' }],
        ],
      ],
    );
    expect(calls[0]?.params).toEqual(['2026-09-20']);
    expect(valueOf(facts, 'ai.calls', { dimKey: 'type', dimValue: 'lead.summary' })).toBe(10);
    expect(valueOf(facts, 'ai.failures')).toBe(1);
    expect(valueOf(facts, 'ai.cost', { currency: 'USD' })).toBe(2500);
  });

  it('dating: Spotlights started', async () => {
    const { facts } = await run(
      'dating',
      (registry, dataSource) => new DatingAnalyticsSource(registry, dataSource),
      [[/dating_spotlights/u, [{ value: '8' }]]],
    );
    expect(valueOf(facts, 'dating.spotlights')).toBe(8);
  });
});
