/**
 * `rsvp`'s figures for §34's Organizer dashboard (P89 · `ANA-1`): people who
 * said they are going, checked in or did not show, joined a waitlist, and the
 * tickets sold and what they sold for — per group and for the platform.
 *
 * Every count comes from this module's own rows. `rsvps` and
 * `event_waitlist_entries` carry `group_id` themselves; a ticket order does
 * not, and reading `events` would be another module's table, so an order finds
 * its group through the RSVP a settled order writes for its buyer (P86b: "a
 * thing bought is the thing that already exists"). An event with no group
 * counts on the platform only.
 *
 * Attendance is the RSVP's **current** mark, counted on the day it was made, so
 * an undone check-in stops counting when the day is recomputed. Ticket sales
 * are the ticket price paid (subtotal less discount), not the platform's fee,
 * counted on the day the order was paid and still counted if it was refunded
 * later — a refund is revenue's business (`revenue.refunded`), not a sale that
 * never happened.
 *
 * **Dues and donations (TASK-103d · `RSVP-5`, q713's dues item)** follow the
 * ticket rule: a period's or a gift's face value — never the fee on top —
 * counted on the day it was paid and still counted after a refund. A dues
 * charge carries its `group_id`. A donation carries only its event, and the
 * event's group is the event module's to say, so it is asked through
 * `EVENT_RSVPS` once per event that took a gift that day — a handful, because
 * only a `fundraising` event takes gifts. A failed payment is a member's dues
 * moving to `past_due` (once per period however many retries follow) and a
 * lapse the move to `lapsed`, both read from the append-only transition log.
 *
 * **A Pro Network's RSVPs (P100c · `NET-1`)**: the RSVP, attendance and waitlist
 * figures (not the tickets) also count for the network the row's group was in that day, which
 * only the group module can say (`NETWORK_ANALYTICS`). A network event's RSVPs
 * carry its home group, which is one of the network's.
 */

import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  analyticsFactsOf,
  type AnalyticsFactDraft,
  type AnalyticsSourceRow,
} from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import {
  NETWORK_ANALYTICS,
  type NetworkAnalyticsPort,
} from '../../group/networks/network-analytics.port.js';

interface GroupCountRow {
  group_id: string | null;
  value: string;
}

/** An order, a dues period or a gift that was paid, whatever happened to it afterwards. */
const WAS_PAID = `('paid', 'refunded', 'disputed', 'charged_back')`;

interface MoneyRow {
  group_id?: string | null;
  event_id?: string;
  currency: string;
  value: string;
  amount: string;
}

@Injectable()
export class RsvpAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(NETWORK_ANALYTICS) private readonly networks: NetworkAnalyticsPort,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'rsvp',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const window = [from, until];
    const [going, attendance, waitlist, tickets, groupNetworks, dues, duesMoves, gifts] =
      await Promise.all([
        this.dataSource.query<GroupCountRow[]>(
          `SELECT group_id, count(*) AS value FROM rsvps
          WHERE first_going_at >= $1 AND first_going_at < $2 GROUP BY group_id`,
          window,
        ),
        this.dataSource.query<(GroupCountRow & { attendance: string })[]>(
          `SELECT group_id, attendance, count(*) AS value FROM rsvps
          WHERE attendance IS NOT NULL AND attendance_at >= $1 AND attendance_at < $2
          GROUP BY group_id, attendance`,
          window,
        ),
        this.dataSource.query<GroupCountRow[]>(
          `SELECT group_id, count(*) AS value FROM event_waitlist_entries
          WHERE joined_at >= $1 AND joined_at < $2 GROUP BY group_id`,
          window,
        ),
        this.dataSource.query<(GroupCountRow & { currency: string; revenue: string })[]>(
          `SELECT r.group_id, o.currency, SUM(o.quantity) AS value,
                SUM(o.subtotal_minor - o.discount_minor) AS revenue
           FROM event_ticket_orders o
           LEFT JOIN rsvps r ON r.event_id = o.event_id AND r.user_id = o.buyer_user_id
          WHERE o.status IN ${WAS_PAID} AND o.paid_at >= $1 AND o.paid_at < $2
          GROUP BY r.group_id, o.currency`,
          window,
        ),
        this.networks.networksOfGroupsDuring(from, until),
        this.dataSource.query<MoneyRow[]>(
          `SELECT group_id, currency, count(*) AS value, SUM(amount_minor) AS amount
           FROM member_dues_charges
          WHERE status IN ${WAS_PAID} AND paid_at >= $1 AND paid_at < $2
          GROUP BY group_id, currency`,
          window,
        ),
        this.dataSource.query<(GroupCountRow & { to_status: string })[]>(
          `SELECT d.group_id, t.to_status, count(*) AS value
           FROM member_dues_transitions t
           JOIN member_dues d ON d.id = t.dues_id
          WHERE t.subject = 'dues' AND t.to_status IN ('past_due', 'lapsed')
            AND t.at >= $1 AND t.at < $2
          GROUP BY d.group_id, t.to_status`,
          window,
        ),
        this.dataSource.query<MoneyRow[]>(
          `SELECT event_id, currency, count(*) AS value, SUM(amount_minor) AS amount
           FROM event_donations
          WHERE status IN ${WAS_PAID} AND paid_at >= $1 AND paid_at < $2
          GROUP BY event_id, currency`,
          window,
        ),
      ]);
    const giftGroups = await this.groupsOfEvents(gifts.map((row) => row.event_id ?? ''));
    const giftRows = gifts.map((row) => ({
      group_id: giftGroups.get(row.event_id ?? '') ?? null,
      currency: row.currency,
      value: row.value,
      amount: row.amount,
    }));
    const perGroup = (rows: readonly GroupCountRow[]) =>
      rows.map((row) => ({
        subjects: {
          group: row.group_id,
          network: row.group_id === null ? null : (groupNetworks.get(row.group_id) ?? null),
        },
        value: row.value,
      }));
    return [
      ...analyticsFactsOf('rsvp.going', perGroup(going)),
      ...analyticsFactsOf(
        'rsvp.check_ins',
        perGroup(attendance.filter((row) => row.attendance === 'checked_in')),
      ),
      ...analyticsFactsOf(
        'rsvp.no_shows',
        perGroup(attendance.filter((row) => row.attendance === 'no_show')),
      ),
      ...analyticsFactsOf('rsvp.waitlist_joins', perGroup(waitlist)),
      ...analyticsFactsOf('tickets.sold', perGroup(tickets)),
      ...analyticsFactsOf(
        'tickets.revenue',
        tickets.map((row) => ({
          subjects: { group: row.group_id },
          currency: row.currency,
          value: row.revenue,
        })),
      ),
      ...analyticsFactsOf('dues.paid', countsOf(dues)),
      ...analyticsFactsOf('dues.collected', amountsOf(dues)),
      ...analyticsFactsOf(
        'dues.failed',
        countsOf(duesMoves.filter((row) => row.to_status === 'past_due')),
      ),
      ...analyticsFactsOf(
        'dues.lapsed',
        countsOf(duesMoves.filter((row) => row.to_status === 'lapsed')),
      ),
      ...analyticsFactsOf('donations.paid', countsOf(giftRows)),
      ...analyticsFactsOf('donations.raised', amountsOf(giftRows)),
    ];
  }

  /** Each event's group, asked of the event module; an event it no longer has counts on the platform. */
  private async groupsOfEvents(eventIds: readonly string[]): Promise<Map<string, string | null>> {
    const unique = [...new Set(eventIds)];
    const facts = await Promise.all(unique.map(async (id) => this.events.factsFor(id)));
    return new Map(unique.map((id, index) => [id, facts[index]?.groupId ?? null]));
  }
}

function countsOf(
  rows: readonly { group_id?: string | null; value: string }[],
): AnalyticsSourceRow[] {
  return rows.map((row) => ({ subjects: { group: row.group_id ?? null }, value: row.value }));
}

function amountsOf(rows: readonly MoneyRow[]): AnalyticsSourceRow[] {
  return rows.map((row) => ({
    subjects: { group: row.group_id ?? null },
    currency: row.currency,
    value: row.amount,
  }));
}
