/**
 * The registry contributors the RSVP, services and event modules hand to other
 * modules: `AUTH-6` erasure and export, profile stats, the calendar's
 * attendance source, the group signal, and the three analytics sources. Each
 * registers itself and answers from its own rows; the analytics sources are
 * asserted on which metric each grouped row becomes.
 */

import { describe, expect, it, vi } from 'vitest';

import { EventAnalyticsSource } from '../../../src/modules/event/analytics/event-analytics.source.js';
import { RsvpAnalyticsSource } from '../../../src/modules/rsvp/analytics/rsvp-analytics.source.js';
import {
  RsvpAttendanceContributor,
  RsvpAttendedStatContributor,
  RsvpDataRightsContributor,
  RsvpGroupSignalContributor,
  RsvpProfileStatContributor,
} from '../../../src/modules/rsvp/contributors/rsvp-registrations.js';
import { ServicesAnalyticsSource } from '../../../src/modules/services/analytics/services-analytics.source.js';
import { ServicesDataRightsContributor } from '../../../src/modules/services/services-data-rights.contributor.js';

const NOW = new Date('2026-09-20T12:00:00.000Z');
const FROM = new Date('2026-09-19T00:00:00.000Z');

interface Registered {
  name?: string;
  erase?: (userId: string) => Promise<unknown>;
  exportFor?: (userId: string) => Promise<unknown>;
  factsFor?: (from: Date, until: Date) => Promise<unknown>;
}

function registry() {
  const entries: Registered[] = [];
  return { entries, register: vi.fn((entry: Registered) => entries.push(entry)) };
}

describe('RsvpDataRightsContributor', () => {
  it('erases in a transaction and exports rows without queue positions', async () => {
    const reg = registry();
    const dataSource = { transaction: vi.fn(async (work: (m: unknown) => unknown) => work({})) };
    const store = {
      erase: vi.fn(async () => ({ deleted: 3, forgotten: 2 })),
      ofUser: vi.fn(async () => [
        { eventId: 'e', status: 'going', guests: 1, answers: [], respondedAt: NOW },
      ]),
      waitlistEntriesOfUser: vi.fn(async () => [
        {
          eventId: 'e',
          status: 'offered',
          guests: 0,
          joinedAt: NOW,
          offeredAt: NOW,
          resolvedAt: null,
          position: 4,
        },
        {
          eventId: 'f',
          status: 'claimed',
          guests: 0,
          joinedAt: NOW,
          offeredAt: null,
          resolvedAt: NOW,
        },
      ]),
      checkInsOfUser: vi.fn(async () => [
        { eventId: 'e', action: 'checked_in', method: 'qr', recordedAt: NOW },
      ]),
    };
    const contributor = new RsvpDataRightsContributor(
      reg as never,
      dataSource as never,
      store as never,
      { deleteForUser: async () => 0, ofUser: async () => [] } as never,
    );
    contributor.onModuleInit();
    const entry = reg.entries[0]!;
    expect(entry.name).toBe('rsvp');
    expect(await entry.erase?.('u')).toEqual({
      removed: { postgres: 3 },
      retained: { postgres: 2 },
    });
    const exported = (await entry.exportFor?.('u')) as {
      waitlistEntries: Record<string, unknown>[];
      checkIns: unknown[];
      rsvps: unknown[];
    };
    expect(exported.rsvps).toEqual([
      { eventId: 'e', status: 'going', guests: 1, answers: [], respondedAt: NOW.toISOString() },
    ]);
    expect(exported.waitlistEntries[0]).not.toHaveProperty('position');
    expect(exported.waitlistEntries.map((w) => [w['offeredAt'], w['resolvedAt']])).toEqual([
      [NOW.toISOString(), null],
      [null, NOW.toISOString()],
    ]);
    expect(exported.checkIns).toHaveLength(1);
  });
});

describe('RSVP stat, attendance and group contributors', () => {
  it('register themselves and answer from the store', async () => {
    const reg = registry();
    const store = {
      attendedCountOf: vi.fn(async () => 4),
      goingCountOf: vi.fn(async () => 7),
      attendingEventIds: vi.fn(async () => ['e1']),
      attendingAmong: vi.fn(async () => ['u1']),
      goingCountForGroup: vi.fn(async () => 12),
    };
    const attended = new RsvpAttendedStatContributor(reg as never, store as never);
    const going = new RsvpProfileStatContributor(reg as never, store as never);
    const attendance = new RsvpAttendanceContributor(reg as never, store as never);
    const signal = new RsvpGroupSignalContributor(reg as never, store as never);
    for (const c of [attended, going, attendance, signal]) c.onModuleInit();
    expect(reg.register).toHaveBeenCalledTimes(4);

    expect(await attended.valueFor('u')).toBe('4');
    expect(await going.valueFor('u')).toBe('7');
    expect(attended.key).toBe('events_attended');
    expect(going.key).toBe('rsvp_count');
    expect(await attendance.eventIdsFor('u')).toEqual(['e1']);
    expect(await attendance.attendingAmong('e1', ['u1', 'u2'])).toEqual(['u1']);
    expect(await signal.groupSignals('g')).toEqual({ attendance: 12 });
  });
});

describe('ServicesDataRightsContributor', () => {
  it('deletes projects, detaches appointments and authored rows, and exports both', async () => {
    const reg = registry();
    const store = {
      deleteProjectsOf: vi.fn(async () => 2),
      detachAppointmentsOf: vi.fn(async () => 1),
      detachActor: vi.fn(async () => 3),
      projectsOf: vi.fn(async () => ({
        items: [
          {
            id: 'p',
            status: 'open',
            title: 'Paint',
            description: 'Walls',
            answers: {},
            timing: 'flexible',
            desiredDate: null,
            locationLabel: 'Islington',
            createdAt: NOW,
          },
        ],
        total: 1,
      })),
      appointmentsOfUser: vi.fn(async () => ({
        items: [{ id: 'a', businessId: 'b', startsAt: NOW, status: 'requested', note: null }],
        total: 1,
      })),
    };
    new ServicesDataRightsContributor(reg as never, store as never).onModuleInit();
    const entry = reg.entries[0]!;
    expect(await entry.erase?.('u')).toEqual({
      removed: { service_projects: 2 },
      retained: { service_appointments: 1, service_records_authored: 3 },
    });
    expect(await entry.exportFor?.('u')).toEqual({
      serviceProjects: [
        {
          id: 'p',
          status: 'open',
          title: 'Paint',
          description: 'Walls',
          answers: {},
          timing: 'flexible',
          desiredDate: null,
          locationLabel: 'Islington',
          createdAt: NOW.toISOString(),
        },
      ],
      appointments: [
        { id: 'a', businessId: 'b', startsAt: NOW.toISOString(), status: 'requested', note: null },
      ],
    });
  });
});

function metricsOf(facts: unknown): string[] {
  return [...new Set((facts as { metric: string }[]).map((fact) => fact.metric))].toSorted();
}

describe('analytics sources', () => {
  it('rsvp: going, check-ins, no-shows, joins, tickets sold and revenue', async () => {
    const reg = registry();
    const dataSource = { query: vi.fn() };
    dataSource.query
      .mockResolvedValueOnce([{ group_id: 'g', value: '3' }])
      .mockResolvedValueOnce([
        { group_id: 'g', attendance: 'checked_in', value: '2' },
        { group_id: 'g', attendance: 'no_show', value: '1' },
      ])
      .mockResolvedValueOnce([{ group_id: null, value: '4' }])
      .mockResolvedValueOnce([{ group_id: 'g', currency: 'GBP', value: '2', revenue: '5000' }])
      .mockResolvedValueOnce([{ group_id: 'g', currency: 'GBP', value: '1', amount: '500' }])
      .mockResolvedValueOnce([
        { group_id: 'g', to_status: 'past_due', value: '1' },
        { group_id: 'g', to_status: 'lapsed', value: '1' },
      ])
      .mockResolvedValueOnce([{ event_id: 'e', currency: 'GBP', value: '1', amount: '2500' }]);
    const source = new RsvpAnalyticsSource(
      reg as never,
      dataSource as never,
      { networksOfGroupsDuring: async () => new Map([['g', 'n']]) },
      { factsFor: async () => ({ groupId: 'g' }) } as never,
    );
    source.onModuleInit();
    expect(reg.entries[0]?.name).toBe('rsvp');
    const facts = await reg.entries[0]!.factsFor!(FROM, NOW);
    expect(metricsOf(facts)).toEqual([
      'donations.paid',
      'donations.raised',
      'dues.collected',
      'dues.failed',
      'dues.lapsed',
      'dues.paid',
      'rsvp.check_ins',
      'rsvp.going',
      'rsvp.no_shows',
      'rsvp.waitlist_joins',
      'tickets.revenue',
      'tickets.sold',
    ]);
    expect(dataSource.query.mock.calls[0]?.[1]).toEqual([FROM, NOW]);
  });

  it('services: leads, quotes, first responses and response minutes', async () => {
    const reg = registry();
    const dataSource = { query: vi.fn() };
    dataSource.query
      .mockResolvedValueOnce([{ business_id: 'b', value: '5' }])
      .mockResolvedValueOnce([{ business_id: 'b', value: '2' }])
      .mockResolvedValueOnce([{ business_id: 'b', value: '2', minutes: '90' }]);
    const source = new ServicesAnalyticsSource(reg as never, dataSource as never);
    source.onModuleInit();
    expect(metricsOf(await reg.entries[0]!.factsFor!(FROM, NOW))).toEqual([
      'services.first_responses',
      'services.leads',
      'services.quotes',
      'services.response_minutes',
    ]);
  });

  it('event: created, published and cancelled per group and type', async () => {
    const reg = registry();
    const dataSource = {
      query: vi.fn(async () => [
        { group_id: 'g', type: 'meetup', created: '2', published: '1', cancelled: '1' },
      ]),
    };
    const source = new EventAnalyticsSource(reg as never, dataSource as never, {
      networksOfGroupsDuring: async () => new Map([['g', 'n']]),
    });
    source.onModuleInit();
    expect(metricsOf(await reg.entries[0]!.factsFor!(FROM, NOW))).toEqual([
      'events.cancelled',
      'events.created',
      'events.published',
    ]);
  });
});
