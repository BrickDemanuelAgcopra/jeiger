/**
 * P47 · TASK-047 — the loop's edges (`CS-6`, `AUTH-6`; PDD §8.2, §17, §18).
 *
 * - `reapportionForCounter`, property-tested: whatever the shares held, an
 *   approved percentage leaves shares that total 100, the proposer at the
 *   proposal, nobody negative, and a party who paid nothing still paying nothing
 *   unless everybody else paid nothing;
 * - `ProposalNotifier`: which template, to whom, saying what — and it never throws;
 * - `CostShareDataRightsContributor`: `decided_by` forgotten, the decision kept;
 * - `EventFunnelRecorder`: one counter increment and one `analytics_events` row
 *   per step, and a failing store fails nothing;
 * - `EventNegotiationProvider`: writes a negotiated time and venue and publishes
 *   `event.updated` with `reverifyVenue` only when asked.
 */

import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { EVENT_FUNNEL_STEPS, ORGANIZER_PARTY } from '@jeiger/contracts';

import { EventFunnelRecorder } from '../../../src/modules/analytics/event-funnel.recorder.js';
import { CostShareDataRightsContributor } from '../../../src/modules/costshare/costshare-data-rights.contributor.js';
import { reapportionForCounter } from '../../../src/modules/costshare/engine/reapportion.js';
import {
  DECISION_SENTENCE,
  ProposalNotifier,
} from '../../../src/modules/costshare/invitations/proposal-notifier.service.js';
import { EventNegotiationProvider } from '../../../src/modules/event/negotiation/event-negotiation.provider.js';
import { EventEvents } from '../../../src/modules/event/event.events.js';
import { METRICS } from '../../../src/telemetry/metrics.constants.js';
import { FakeMeter } from '../../support/fake-meter.js';
import {
  EVENT,
  FakeCostShareStore,
  FakeNegotiationPort,
  ORGANIZER,
  participant,
  PARTICIPANT_A,
  PARTICIPANT_B,
  snapshot,
  VENUE,
} from './support/costshare-fakes.js';

/*
 * ------------------------------------------------------------ the engine
 */

function largest(weights: number[], total: number): number[] {
  const parts = weights.map((weight) => Math.floor((100 * weight) / total));
  let leftover = 100 - parts.reduce((sum, value) => sum + value, 0);
  for (let index = 0; leftover > 0; index = (index + 1) % parts.length) {
    parts[index] = (parts[index] ?? 0) + 1;
    leftover -= 1;
  }
  return parts;
}

describe('reapportionForCounter — properties (PDD §18 "shares sum to 100%")', () => {
  /** Two to twelve parties with whole shares totalling 100, the organizer first. */
  const partiesArb = fc
    .integer({ min: 1, max: 11 })
    .chain((others) =>
      fc.array(fc.nat({ max: 100 }), { minLength: others + 1, maxLength: others + 1 }),
    )
    .map((weights) => {
      const total = weights.reduce((sum, value) => sum + value, 0);
      const pcts =
        total === 0 ? weights.map((_, index) => (index === 0 ? 100 : 0)) : largest(weights, total);
      return pcts.map((pct, index) => ({
        party: index === 0 ? ORGANIZER_PARTY : `p${index}`,
        pct,
      }));
    });

  it('totals 100, puts the proposer at the proposal, and never goes negative', () => {
    fc.assert(
      fc.property(partiesArb, fc.nat({ max: 100 }), fc.nat(), (current, pct, pick) => {
        const proposer = current[1 + (pick % (current.length - 1))]!.party;
        const result = reapportionForCounter(current, proposer, pct);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.shares.reduce((sum, share) => sum + share.pct, 0)).toBe(100);
        expect(result.shares.find((share) => share.party === proposer)?.pct).toBe(pct);
        expect(result.shares.every((share) => Number.isInteger(share.pct) && share.pct >= 0)).toBe(
          true,
        );
        expect(result.shares.map((share) => share.party)).toEqual(current.map((row) => row.party));
      }),
      { numRuns: 500 },
    );
  });

  it('keeps a party who paid nothing at nothing, unless every other party paid nothing', () => {
    fc.assert(
      fc.property(partiesArb, fc.nat({ max: 100 }), (current, pct) => {
        const proposer = current.at(-1)!.party;
        const others = current.filter((row) => row.party !== proposer);
        const result = reapportionForCounter(current, proposer, pct);
        if (!result.ok) return;
        if (others.every((row) => row.pct === 0)) return;
        for (const row of others) {
          if (row.pct === 0) {
            expect(result.shares.find((share) => share.party === row.party)?.pct).toBe(0);
          }
        }
        // `changed` names exactly the others whose percentage moved.
        expect([...result.changed].toSorted()).toEqual(
          others
            .filter(
              (row) => result.shares.find((share) => share.party === row.party)?.pct !== row.pct,
            )
            .map((row) => row.party)
            .toSorted(),
        );
      }),
      { numRuns: 500 },
    );
  });

  it('splits in proportion: 90 points over 34 and 33 and 33', () => {
    const result = reapportionForCounter(
      [
        { party: ORGANIZER_PARTY, pct: 34 },
        { party: 'a', pct: 33 },
        { party: 'b', pct: 33 },
      ],
      'b',
      10,
    );
    expect(result).toEqual({
      ok: true,
      shares: [
        { party: ORGANIZER_PARTY, pct: 46 },
        { party: 'a', pct: 44 },
        { party: 'b', pct: 10 },
      ],
      changed: [ORGANIZER_PARTY, 'a'],
    });
  });

  it('refuses unbound shares, a proposer not on the event, and nobody to hand the rest to', () => {
    expect(
      reapportionForCounter(
        [
          { party: ORGANIZER_PARTY, pct: null },
          { party: 'a', pct: null },
        ],
        'a',
        30,
      ),
    ).toMatchObject({ ok: false, errors: [{ code: 'unexpected_input' }] });
    expect(reapportionForCounter([{ party: ORGANIZER_PARTY, pct: 100 }], 'a', 30)).toMatchObject({
      ok: false,
      errors: [{ code: 'share_unbalanced', party: 'a' }],
    });
    expect(reapportionForCounter([{ party: 'a', pct: 100 }], 'a', 30)).toMatchObject({
      ok: false,
      errors: [{ code: 'share_unbalanced' }],
    });
    expect(
      reapportionForCounter(
        [
          { party: ORGANIZER_PARTY, pct: 50 },
          { party: 'a', pct: 50 },
        ],
        'a',
        30.5,
      ),
    ).toMatchObject({ ok: false });
  });
});

/*
 * ------------------------------------------------------------ the notifier
 */

function notifierWorld() {
  const port = new FakeNegotiationPort();
  port.seed(
    snapshot({
      state: 'Sent',
      participants: [
        participant(PARTICIPANT_A, { name: 'Ana' }),
        participant(PARTICIPANT_B, {
          name: 'Ben',
          userId: 'aaaaaaaa-0000-4000-8000-00000000b0b0',
        }),
      ],
    }),
  );
  const content = { nameOf: vi.fn(async () => 'Olivia') };
  const notifications = {
    trigger: vi.fn(async (_input: unknown) => ({ notificationId: 'n', enqueued: 1 })),
  };
  const notifier = new ProposalNotifier(port, content as never, notifications as never);
  const calls = () =>
    notifications.trigger.mock.calls.map(
      (call) =>
        call[0] as {
          templateKey: string;
          recipients: Record<string, unknown>[];
          variables: Record<string, string>;
          idempotencyKey: string;
        },
    );
  return { port, notifier, notifications, calls };
}

describe('ProposalNotifier', () => {
  it('tells the proposer the decision, and other accepted participants of a new time or place', async () => {
    const { notifier, calls } = notifierWorld();
    await notifier.decided({
      eventId: EVENT,
      roundId: 'r1',
      participantId: PARTICIPANT_A,
      outcome: 'approved',
      state: 'Confirmed',
      scheduleChangedFor: [PARTICIPANT_B],
    });

    expect(calls().map((call) => call.templateKey)).toEqual([
      'new.event_decision',
      'new.event_decision',
    ]);
    expect(calls()[0]).toMatchObject({
      recipients: [{ email: 'a01@example.org' }],
      variables: {
        actorName: 'Olivia',
        decision: DECISION_SENTENCE.approved,
        eventTitle: 'Wine night',
        stateText: 'Everyone is in: the event is confirmed.',
      },
      idempotencyKey: 'proposal:r1:decision',
    });
    expect(calls()[1]).toMatchObject({
      recipients: [{ userId: 'aaaaaaaa-0000-4000-8000-00000000b0b0' }],
      variables: { decision: 'changed the time or place' },
      idempotencyKey: `proposal:r1:schedule:${PARTICIPANT_B}`,
    });
  });

  it('tells both sides a round lapsed, and the organizer the invitations expired', async () => {
    const { notifier, calls } = notifierWorld();
    await notifier.roundExpired({
      eventId: EVENT,
      roundId: 'r2',
      participantId: PARTICIPANT_A,
      state: 'Sent',
    });
    await notifier.eventExpired(EVENT, '2026-09-23T12:00:00.000Z');

    expect(
      calls().map((call) => [call.recipients[0], call.variables.actorName, call.idempotencyKey]),
    ).toEqual([
      [
        { email: 'a01@example.org', displayName: 'Ana' },
        'Olivia',
        'proposal:r2:expired:participant',
      ],
      [{ userId: ORGANIZER }, 'Ana', 'proposal:r2:expired:organizer'],
      [{ userId: ORGANIZER }, 'The invitations', `event:${EVENT}:expired:2026-09-23T12:00:00.000Z`],
    ]);
  });

  it('never throws when the engine refuses, and sends nothing for an unknown event', async () => {
    const { notifier, notifications } = notifierWorld();
    notifications.trigger.mockRejectedValue(new Error('redis down'));
    await expect(
      notifier.decided({
        eventId: EVENT,
        roundId: 'r3',
        participantId: PARTICIPANT_A,
        outcome: 'rejected_final',
        state: 'Sent',
        scheduleChangedFor: [],
      }),
    ).resolves.toBeUndefined();

    notifications.trigger.mockClear();
    await notifier.eventExpired('eeeeeeee-0000-4000-8000-0000000000ff', 'x');
    expect(notifications.trigger).not.toHaveBeenCalled();
  });
});

/*
 * ---------------------------------------------------------- data rights
 */

describe('CostShareDataRightsContributor (AUTH-6)', () => {
  it('forgets who decided and keeps the decision; exports what the person decided', async () => {
    const store = new FakeCostShareStore();
    const registry = { register: vi.fn() };
    const dataSource = { transaction: async <T>(run: (m: unknown) => Promise<T>) => run({}) };
    const contributor = new CostShareDataRightsContributor(
      registry as never,
      dataSource as never,
      store as never,
    );
    contributor.onModuleInit();
    expect(registry.register).toHaveBeenCalledWith(expect.objectContaining({ name: 'costshare' }));

    const roundId = await store.openRound({
      eventId: EVENT,
      participantId: PARTICIPANT_A,
      roundNo: 1,
      proposedPct: 30,
      proposedStartsAt: null,
      proposedVenueId: null,
      expiresAt: new Date('2026-09-23T12:00:00.000Z'),
    });
    await store.decideRound(roundId, {
      status: 'approved',
      decidedBy: ORGANIZER,
      decidedAt: new Date('2026-09-21T12:00:00.000Z'),
    });

    expect(await contributor.exportFor(ORGANIZER)).toEqual({
      rpsPaymentAnswers: [],
      proposalDecisions: [
        {
          roundId,
          eventId: EVENT,
          roundNo: 1,
          status: 'approved',
          decidedAt: '2026-09-21T12:00:00.000Z',
        },
      ],
    });
    expect(await contributor.erase(ORGANIZER)).toEqual({
      removed: { postgres: 0 },
      retained: { postgres: 1 },
    });
    expect(store.rounds[0]).toMatchObject({ status: 'approved', decidedBy: null });
    expect(await contributor.erase(ORGANIZER)).toEqual({
      removed: { postgres: 0 },
      retained: { postgres: 0 },
    });
    expect(await contributor.exportFor(ORGANIZER)).toEqual({
      proposalDecisions: [],
      rpsPaymentAnswers: [],
    });
  });
});

/*
 * ---------------------------------------------------------- the funnel
 */

describe('EventFunnelRecorder (PDD §17)', () => {
  it('counts the step by kind and writes an analytics_events row with no account id', async () => {
    const meter = new FakeMeter();
    const analytics = { record: vi.fn(async () => undefined) };
    const recorder = new EventFunnelRecorder(analytics as never, meter as never);

    await recorder.record('counter_approved', {
      eventId: EVENT,
      eventType: 'date',
      properties: { round: '2' },
    });

    expect(meter.added).toEqual([
      {
        name: METRICS.eventFunnel.name,
        value: 1,
        attributes: { step: 'counter_approved', event_type: 'date' },
      },
    ]);
    expect(analytics.record).toHaveBeenCalledWith({
      type: 'event_funnel.counter_approved',
      entityType: 'event',
      entityId: EVENT,
      properties: { eventType: 'date', round: '2' },
    });
    // The attributes are exactly the declared, closed set.
    expect(Object.keys(meter.added[0]!.attributes).toSorted()).toEqual(
      [...METRICS.eventFunnel.attributes].toSorted(),
    );
    expect(EVENT_FUNNEL_STEPS).toContain('counter_approved');
  });

  it('fails nothing when the counter throws: the analytics row is still written', async () => {
    const analytics = { record: vi.fn(async () => undefined) };
    const meter = {
      createCounter: () => ({
        add: () => {
          throw new Error('exporter gone');
        },
      }),
    };
    const recorder = new EventFunnelRecorder(analytics as never, meter as never);
    await expect(
      recorder.record('sent', { eventId: EVENT, eventType: 'meetup' }),
    ).resolves.toBeUndefined();
    expect(analytics.record).toHaveBeenCalledTimes(1);
  });
});

/*
 * ------------------------------------------------- the event module's port
 */

function negotiationProvider() {
  const rows = new Map<string, Record<string, unknown>>([[EVENT, { id: EVENT, groupId: null }]]);
  const store = {
    findById: async (id: string) => rows.get(id),
    update: vi.fn(async (_id: string, patch: Record<string, unknown>) => patch),
    updateParticipant: vi.fn(async () => undefined),
  };
  const bus = { publish: vi.fn(async (_event: unknown) => ({})) };
  const port = new EventNegotiationProvider(
    store as never,
    {} as never,
    {} as never,
    new EventEvents(bus as never),
  );
  return { port, store, bus };
}

describe('EventNegotiationProvider — negotiated schedule (P47)', () => {
  it('writes starts_at and venue_business_id from the patch', async () => {
    const { port, store } = negotiationProvider();
    const startsAt = new Date('2026-10-05T19:00:00.000Z');
    await port.applyNegotiation(EVENT, { startsAt, venueBusinessId: VENUE }, {} as never);
    expect(store.update).toHaveBeenCalledWith(EVENT, { startsAt, venueBusinessId: VENUE }, {});
  });

  it('publishes event.updated as a schedule change, with reverifyVenue only when asked', async () => {
    const { port, bus } = negotiationProvider();
    await port.announceScheduleChange(EVENT, ORGANIZER, { reverifyVenue: false });
    await port.announceScheduleChange(EVENT, ORGANIZER, { reverifyVenue: true });
    await port.announceScheduleChange('eeeeeeee-0000-4000-8000-0000000000ff', null, {
      reverifyVenue: true,
    });

    const payloads = bus.publish.mock.calls.map(
      (call) => (call[0] as { name: string; payload: unknown }).payload,
    );
    expect(bus.publish.mock.calls.map((call) => (call[0] as { name: string }).name)).toEqual([
      'event.updated',
      'event.updated',
    ]);
    expect(payloads).toEqual([
      { eventId: EVENT, groupId: null, change: 'schedule' },
      { eventId: EVENT, groupId: null, change: 'schedule', reverifyVenue: true },
    ]);
  });
});
