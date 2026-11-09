/**
 * `NegotiationService` end to end over in-memory ports (`CS-1`, `CS-2`, `CS-3`,
 * `CS-7`, `EVT-7`): terms, send, answers, organizer cancel and expiry — the
 * machines' transitions as the service drives them, with the guards around each.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CostShareRejectedError } from '../../../src/modules/costshare/costshare-errors.js';
import { CostShareCancelListener } from '../../../src/modules/costshare/negotiation/cost-share-cancel.listener.js';
import { InviteExpiryProcessor } from '../../../src/modules/costshare/negotiation/invite-expiry.processor.js';
import {
  ACTOR,
  CAKE,
  EVENT,
  GUEST_USER,
  harness,
  OUTSIDER,
  participant,
  PARTICIPANT_A,
  PARTICIPANT_B,
  PARTICIPANT_C,
  published,
  snapshot,
  WINE,
  type Harness,
} from './support/costshare-fakes.js';

const NOW = new Date('2026-09-20T12:00:00.000Z');

async function refusal(run: () => Promise<unknown>): Promise<CostShareRejectedError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof CostShareRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

function codes(error: CostShareRejectedError): string[] {
  return (error.details?.errors ?? []).map((entry) => `${entry.field}:${entry.code}`);
}

let h: Harness;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  h = harness();
});

afterEach(() => {
  vi.useRealTimers();
});

/*
 * ------------------------------------------------------------------- terms
 */

describe('setTerms — choosing the scheme (EVT-7, CS-1, CS-2)', () => {
  it('splits a meetup equally among the organizer and the participants, and stores the shares', async () => {
    h.port.seed(
      snapshot({ participants: [participant(PARTICIPANT_A), participant(PARTICIPANT_B)] }),
    );

    const view = await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' });

    expect(view.rows.map((row) => [row.role, row.pct])).toEqual([
      ['organizer', 34],
      ['participant', 33],
      ['participant', 33],
    ]);
    // The single theme product at €40.00, split by those percentages to the cent.
    expect(view.estimate.effectiveMinor).toBe(4_000);
    expect(view.rows.map((row) => row.amountMinor)).toEqual([1_360, 1_320, 1_320]);
    expect(view.errors).toEqual([]);

    const event = h.port.get();
    expect(event.participants.map((row) => row.sharePct)).toEqual([33, 33]);
    expect(event.costSchemeId).toBe(h.store.scheme('meetup', 'EQUAL').id);
    expect(event.estimatedCostMinor).toBe(4_000);
    expect(event.state).toBe('Draft');
    expect(h.store.terms.get(EVENT)).toMatchObject({ schemeCode: 'EQUAL', organizerSharePct: 34 });
  });

  it('accepts custom percentages in steps that total 100, and keeps them for re-validation', async () => {
    h.port.seed(
      snapshot({ participants: [participant(PARTICIPANT_A), participant(PARTICIPANT_B)] }),
    );
    const shares = [
      { party: 'organizer', pct: 50 },
      { party: PARTICIPANT_A, pct: 30 },
      { party: PARTICIPANT_B, pct: 20 },
    ];

    const view = await h.service.setTerms(ACTOR, EVENT, {
      eventType: 'meetup',
      scheme: 'CUSTOM',
      shares,
    });

    expect(view.rows.map((row) => row.pct)).toEqual([50, 30, 20]);
    expect(h.store.terms.get(EVENT)?.customShares).toEqual(shares);
  });

  it('marks the wrong row when a custom share is not a step, and saves nothing', async () => {
    h.port.seed(
      snapshot({ participants: [participant(PARTICIPANT_A), participant(PARTICIPANT_B)] }),
    );

    const error = await refusal(() =>
      h.service.setTerms(ACTOR, EVENT, {
        eventType: 'meetup',
        scheme: 'CUSTOM',
        shares: [
          { party: 'organizer', pct: 50 },
          { party: PARTICIPANT_A, pct: 35 },
          { party: PARTICIPANT_B, pct: 15 },
        ],
      }),
    );

    expect(error.reason).toBe('invalid');
    expect(codes(error)).toEqual(['shares[1].pct:not_in_steps', 'shares[2].pct:not_in_steps']);
    expect(h.store.terms.size).toBe(0);
  });

  it('reads the steps from costshare.pct_steps', async () => {
    h.config['costshare.pct_steps'] = [25, 50, 75];
    h.port.seed(snapshot());

    const accepted = await h.service.setTerms(ACTOR, EVENT, {
      eventType: 'meetup',
      scheme: 'CUSTOM',
      shares: [
        { party: 'organizer', pct: 75 },
        { party: PARTICIPANT_A, pct: 25 },
      ],
    });
    expect(accepted.rows.map((row) => row.pct)).toEqual([75, 25]);
    // P52: the view carries the steps, so the form offers what this check accepts.
    expect(accepted.pctSteps).toEqual([25, 50, 75]);
    expect((await h.service.view(ACTOR.userId, EVENT)).pctSteps).toEqual([25, 50, 75]);

    const error = await refusal(() =>
      h.service.setTerms(ACTOR, EVENT, {
        eventType: 'meetup',
        scheme: 'CUSTOM',
        shares: [
          { party: 'organizer', pct: 60 },
          { party: PARTICIPANT_A, pct: 40 },
        ],
      }),
    );
    expect(codes(error)).toContain('shares[0].pct:not_in_steps');
  });

  describe('the RPS Challenge hides other cost inputs (CS-2)', () => {
    beforeEach(() => {
      h.port.seed(snapshot({ type: 'date' }));
    });

    it('is accepted for two people and leaves the shares unbound', async () => {
      const view = await h.service.setTerms(ACTOR, EVENT, {
        eventType: 'date',
        scheme: 'RPS_CHALLENGE',
      });
      expect(view.rows.map((row) => [row.pct, row.amountMinor])).toEqual([
        [null, null],
        [null, null],
      ]);
      expect(h.port.get().participants[0]?.sharePct).toBeNull();
      expect(h.store.terms.get(EVENT)?.organizerSharePct).toBeNull();
    });

    it('refuses percentages', async () => {
      const error = await refusal(() =>
        h.service.setTerms(ACTOR, EVENT, {
          eventType: 'date',
          scheme: 'RPS_CHALLENGE',
          shares: [
            { party: 'organizer', pct: 50 },
            { party: PARTICIPANT_A, pct: 50 },
          ],
        }),
      );
      expect(codes(error)).toEqual(['shares:unexpected_input']);
    });

    it('refuses a cost override, and drops one saved under an earlier scheme', async () => {
      const error = await refusal(() =>
        h.service.setTerms(ACTOR, EVENT, {
          eventType: 'date',
          scheme: 'RPS_CHALLENGE',
          estimatedCostOverrideMinor: 9_000,
        }),
      );
      expect(codes(error)).toEqual(['estimatedCostOverrideMinor:unexpected_input']);

      await h.service.setTerms(ACTOR, EVENT, {
        eventType: 'date',
        scheme: 'FIFTY_FIFTY',
        estimatedCostOverrideMinor: 9_000,
      });
      expect(h.store.terms.get(EVENT)?.overrideCostMinor).toBe('9000');

      const view = await h.service.setTerms(ACTOR, EVENT, {
        eventType: 'date',
        scheme: 'RPS_CHALLENGE',
      });
      expect(view.estimate.overrideMinor).toBeNull();
      expect(h.store.terms.get(EVENT)?.overrideCostMinor).toBeNull();
    });

    it('enforces two persons', async () => {
      h.port.seed(
        snapshot({
          type: 'date',
          participants: [participant(PARTICIPANT_A), participant(PARTICIPANT_B)],
        }),
      );
      const error = await refusal(() =>
        h.service.setTerms(ACTOR, EVENT, { eventType: 'date', scheme: 'RPS_CHALLENGE' }),
      );
      expect(codes(error)).toEqual(['participants:party_count']);
    });

    it('answers a capability refusal in the pipeline’s shape when rps.challenge is not held', async () => {
      h.denied.set('rps.challenge', { allowed: false, reason: 'plan', upgradePath: '/plans' });
      const error = await refusal(() =>
        h.service.setTerms(ACTOR, EVENT, { eventType: 'date', scheme: 'RPS_CHALLENGE' }),
      );
      expect(error.reason).toBe('capability');
      expect(error.details).toMatchObject({
        featureKey: 'rps.challenge',
        reason: 'plan',
        upgradePath: '/plans',
      });
    });
  });

  it('refuses a two-person scheme on a meetup (the catalogue has none)', async () => {
    h.port.seed(snapshot());
    const error = await refusal(() =>
      h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'FIFTY_FIFTY' }),
    );
    expect(codes(error)).toEqual(['scheme:scheme_unavailable']);
  });

  it('refuses a disabled scheme and one outside its regions', async () => {
    h.port.seed(snapshot());
    const equal = h.store.scheme('meetup', 'EQUAL');
    equal.enabled = false;
    expect(
      codes(
        await refusal(() =>
          h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' }),
        ),
      ),
    ).toEqual(['scheme:scheme_unavailable']);

    equal.enabled = true;
    equal.enabledRegions = ['FR'];
    expect(
      (
        await refusal(() =>
          h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' }),
        )
      ).reason,
    ).toBe('invalid');

    equal.enabledRegions = ['DE', 'FR'];
    await expect(
      h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' }),
    ).resolves.toMatchObject({ scheme: 'EQUAL' });
  });

  it('refuses a body naming another kind, an event without cost share, and a stranger', async () => {
    h.port.seed(snapshot());
    expect(
      codes(
        await refusal(() =>
          h.service.setTerms(ACTOR, EVENT, { eventType: 'date', scheme: 'ORGANIZER_ALL' }),
        ),
      ),
    ).toEqual(['eventType:unexpected_input']);

    expect(
      (
        await refusal(() =>
          h.service.setTerms({ ...ACTOR, userId: OUTSIDER }, EVENT, {
            eventType: 'meetup',
            scheme: 'EQUAL',
          }),
        )
      ).reason,
    ).toBe('not_found');

    h.port.seed(snapshot({ type: 'standard' }));
    expect(
      (
        await refusal(() =>
          h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' }),
        )
      ).reason,
    ).toBe('not_found');
  });

  it('refuses once sent, including when a send commits while the terms were being checked', async () => {
    h.port.seed(snapshot({ state: 'Sent' }));
    expect(
      (
        await refusal(() =>
          h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' }),
        )
      ).reason,
    ).toBe('illegal_transition');

    h.port.seed(snapshot());
    h.port.onLock = (event) => h.port.events.set(event.eventId, { ...event, state: 'Sent' });
    expect(
      (
        await refusal(() =>
          h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' }),
        )
      ).reason,
    ).toBe('illegal_transition');
    expect(h.store.terms.size).toBe(0);
  });

  it('offers only the schemes this organizer may choose, in catalogue order', async () => {
    h.port.seed(snapshot({ type: 'date' }));
    expect((await h.service.offered(ACTOR, EVENT)).map((option) => option.code)).toEqual([
      'RPS_CHALLENGE',
      'ORGANIZER_ALL',
      'FIFTY_FIFTY',
      'CUSTOM',
    ]);

    h.denied.set('rps.challenge', { allowed: false, reason: 'geo' });
    h.store.scheme('date', 'CUSTOM').enabledRegions = ['FR'];
    const options = await h.service.offered(ACTOR, EVENT);
    expect(options.map((option) => option.code)).toEqual(['ORGANIZER_ALL', 'FIFTY_FIFTY']);
    expect(options[0]).toMatchObject({ partySize: 2, hidesCostInputs: false });

    // A request whose country is unknown does not match a region list.
    h.denied.clear();
    const unknownCountry = { userId: ACTOR.userId, entitlement: { userId: ACTOR.userId } };
    expect((await h.service.offered(unknownCountry, EVENT)).map((o) => o.code)).not.toContain(
      'CUSTOM',
    );
  });
});

/*
 * -------------------------------------------------------------------- send
 */

describe('a Meetup’s cost share before anybody is invited (TASK-143, PRD §12 q1237)', () => {
  beforeEach(() => {
    h.port.seed(snapshot({ participants: [] }));
  });

  it.each(['EQUAL', 'ORGANIZER_ALL'] as const)(
    'saves %s with nobody invited, the organizer holding all of it',
    async (scheme) => {
      const view = await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme });
      expect(view.rows.map((row) => [row.role, row.pct])).toEqual([['organizer', 100]]);
      // A table that was just saved carries no error: the Send checklist says who is missing.
      expect(view.errors).toEqual([]);
      expect(h.store.terms.get(EVENT)).toMatchObject({ schemeCode: scheme });
    },
  );

  it('still needs the people for Custom', async () => {
    const error = await refusal(() =>
      h.service.setTerms(ACTOR, EVENT, {
        eventType: 'meetup',
        scheme: 'CUSTOM',
        shares: [{ party: 'organizer', pct: 100 }],
      }),
    );
    expect(codes(error)).toContain('participants:party_count');
  });

  it('keeps the planned headcount, keeps it when absent, clears it on null', async () => {
    const saved = await h.service.setTerms(ACTOR, EVENT, {
      eventType: 'meetup',
      scheme: 'EQUAL',
      plannedHeadcount: 6,
    });
    expect(saved.plannedHeadcount).toBe(6);
    expect(h.store.terms.get(EVENT)?.plannedHeadcount).toBe(6);

    const kept = await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' });
    expect(kept.plannedHeadcount).toBe(6);

    const cleared = await h.service.setTerms(ACTOR, EVENT, {
      eventType: 'meetup',
      scheme: 'EQUAL',
      plannedHeadcount: null,
    });
    expect(cleared.plannedHeadcount).toBeNull();
  });

  it('holds the headcount to event.max_participants, and saves nothing over it', async () => {
    h.config['event.max_participants'] = 8;
    const error = await refusal(() =>
      h.service.setTerms(ACTOR, EVENT, {
        eventType: 'meetup',
        scheme: 'EQUAL',
        plannedHeadcount: 9,
      }),
    );
    expect(codes(error)).toEqual(['plannedHeadcount:headcount_too_large']);
    expect(h.store.terms.has(EVENT)).toBe(false);
  });

  it('refuses to send to nobody, and sends once somebody is added, split over the invited list', async () => {
    await h.service.setTerms(ACTOR, EVENT, {
      eventType: 'meetup',
      scheme: 'EQUAL',
      plannedHeadcount: 6,
    });

    const error = await refusal(() => h.service.send(ACTOR, EVENT, { eventType: 'meetup' }));
    expect(codes(error)).toContain('participants:party_count');
    expect(h.port.get().state).toBe('Draft');

    h.port.seed(
      snapshot({ participants: [participant(PARTICIPANT_A), participant(PARTICIPANT_B)] }),
    );
    const view = await h.service.send(ACTOR, EVENT, { eventType: 'meetup' });
    expect(view.state).toBe('Sent');
    // Three people invited and organizing, not the six planned: the headcount is never billed.
    expect(view.rows.map((row) => row.pct)).toEqual([34, 33, 33]);
    expect(view.plannedHeadcount).toBe(6);
  });
});

describe('send — Draft → Sent (CS-7)', () => {
  beforeEach(() => {
    h.port.seed(snapshot());
  });

  it('moves to Sent, stamps the expiry and the round bound, logs, publishes and schedules', async () => {
    h.config['event.invite_expiry_hours'] = 48;
    h.config['event.counter_proposal_max_rounds'] = 5;
    await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'ORGANIZER_ALL' });

    const view = await h.service.send(ACTOR, EVENT, { eventType: 'meetup' });

    const expiresAt = new Date(NOW.getTime() + 48 * 3_600_000);
    expect(view.state).toBe('Sent');
    expect(view.inviteExpiresAt).toBe(expiresAt.toISOString());
    expect(view.maxRounds).toBe(5);
    expect(h.port.get()).toMatchObject({ state: 'Sent', inviteExpiresAt: expiresAt, maxRounds: 5 });
    expect(h.store.transitions).toEqual([
      expect.objectContaining({
        subject: 'event',
        fromState: 'Draft',
        toState: 'Sent',
        trigger: 'send',
        actorKind: 'organizer',
      }),
    ]);
    expect(published(h.bus)).toEqual(['event.sent']);
    expect(h.queues.add).toHaveBeenCalledWith(
      'costshare',
      'invite-expiry',
      { eventId: EVENT, expiresAt: expiresAt.toISOString() },
      { idempotencyKey: `event:${EVENT}:expiry:${expiresAt.toISOString()}`, delay: 48 * 3_600_000 },
    );
  });

  it('freezes the estimate: a price change after send does not move the table', async () => {
    await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' });
    await h.service.send(ACTOR, EVENT, { eventType: 'meetup' });

    h.prices.set(WINE, { priceMinor: '9900', currency: 'EUR' });
    const view = await h.service.view(ACTOR.userId, EVENT);
    expect(view.estimate.computedMinor).toBe(4_000);
    expect(view.rows.map((row) => row.amountMinor)).toEqual([2_000, 2_000]);
  });

  it('prices at send, not at the choice', async () => {
    await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' });
    h.prices.set(WINE, { priceMinor: '5000', currency: 'EUR' });
    const view = await h.service.send(ACTOR, EVENT, { eventType: 'meetup' });
    expect(view.estimate.computedMinor).toBe(5_000);
    expect(h.port.get().estimatedCostMinor).toBe(5_000);
  });

  it('refuses an unpublished event, a missing scheme and a second send', async () => {
    h.port.seed(snapshot({ status: 'draft' }));
    expect(
      (await refusal(() => h.service.send(ACTOR, EVENT, { eventType: 'meetup' }))).reason,
    ).toBe('illegal_transition');

    h.port.seed(snapshot());
    expect(
      codes(await refusal(() => h.service.send(ACTOR, EVENT, { eventType: 'meetup' }))),
    ).toEqual(['scheme:scheme_unavailable']);

    await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' });
    await h.service.send(ACTOR, EVENT, { eventType: 'meetup' });
    expect(
      (await refusal(() => h.service.send(ACTOR, EVENT, { eventType: 'meetup' }))).reason,
    ).toBe('illegal_transition');
    expect(h.store.transitions).toHaveLength(1);
  });

  it('re-validates custom shares against the list as it is at send', async () => {
    await h.service.setTerms(ACTOR, EVENT, {
      eventType: 'meetup',
      scheme: 'CUSTOM',
      shares: [
        { party: 'organizer', pct: 60 },
        { party: PARTICIPANT_A, pct: 40 },
      ],
    });
    const event = h.port.get();
    h.port.seed({ ...event, participants: [...event.participants, participant(PARTICIPANT_B)] });

    const draftView = await h.service.view(ACTOR.userId, EVENT);
    expect(draftView.errors.map((entry) => entry.code)).toEqual(['missing_share']);
    expect(draftView.rows.every((row) => row.amountMinor === null)).toBe(true);

    const error = await refusal(() => h.service.send(ACTOR, EVENT, { eventType: 'meetup' }));
    expect(codes(error)).toEqual(['shares:missing_share']);
    expect(h.port.get().state).toBe('Draft');
  });

  it('adds the other costs to the total, keeps them across saves and bills them (TASK-230)', async () => {
    h.prices.set(WINE, { priceMinor: '4000', currency: 'EUR' });
    const saved = await h.service.setTerms(ACTOR, EVENT, {
      eventType: 'meetup',
      scheme: 'EQUAL',
      otherCostMinor: 1_000,
    });
    expect(saved.estimate).toMatchObject({
      computedMinor: 4_000,
      otherCostMinor: 1_000,
      effectiveMinor: 5_000,
    });
    expect(saved.rows.map((row) => row.amountMinor)).toEqual([2_500, 2_500]);

    // Absent keeps what was saved; `null` clears it.
    const kept = await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' });
    expect(kept.estimate.otherCostMinor).toBe(1_000);
    expect(h.store.terms.get(EVENT)).toMatchObject({ otherCostMinor: '1000' });
    const cleared = await h.service.setTerms(ACTOR, EVENT, {
      eventType: 'meetup',
      scheme: 'EQUAL',
      otherCostMinor: null,
    });
    expect(cleared.estimate.effectiveMinor).toBe(4_000);
  });

  it('takes the other costs as the organizer’s own figure when a price could not be used', async () => {
    h.prices.set(WINE, { priceMinor: '4000', currency: 'GBP' });
    await h.service.setTerms(ACTOR, EVENT, {
      eventType: 'meetup',
      scheme: 'EQUAL',
      otherCostMinor: 0,
    });
    const view = await h.service.send(ACTOR, EVENT, { eventType: 'meetup' });
    expect(view.estimate).toMatchObject({ computedMinor: 0, otherCostMinor: 0, effectiveMinor: 0 });
  });

  it('needs the organizer’s own figure when a price could not be used, except under RPS', async () => {
    h.prices.set(WINE, { priceMinor: '4000', currency: 'GBP' });
    await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' });
    expect(
      codes(await refusal(() => h.service.send(ACTOR, EVENT, { eventType: 'meetup' }))),
    ).toEqual(['otherCostMinor:no_cost']);

    await h.service.setTerms(ACTOR, EVENT, {
      eventType: 'meetup',
      scheme: 'EQUAL',
      estimatedCostOverrideMinor: 6_000,
    });
    const view = await h.service.send(ACTOR, EVENT, { eventType: 'meetup' });
    expect(view.estimate).toMatchObject({
      computedMinor: 0,
      overrideMinor: 6_000,
      effectiveMinor: 6_000,
    });
    expect(h.store.terms.get(EVENT)).toMatchObject({
      computedCostMinor: '0',
      overrideCostMinor: '6000',
    });

    const date = harness();
    date.prices.set(WINE, { priceMinor: '4000', currency: 'GBP' });
    date.port.seed(snapshot({ type: 'date' }));
    await date.service.setTerms(ACTOR, EVENT, { eventType: 'date', scheme: 'RPS_CHALLENGE' });
    await expect(date.service.send(ACTOR, EVENT, { eventType: 'date' })).resolves.toMatchObject({
      state: 'Sent',
    });
  });

  it('asks the scheme’s capability again at send', async () => {
    h.port.seed(snapshot({ type: 'date' }));
    await h.service.setTerms(ACTOR, EVENT, { eventType: 'date', scheme: 'RPS_CHALLENGE' });
    h.denied.set('rps.challenge', { allowed: false, reason: 'flag' });
    expect((await refusal(() => h.service.send(ACTOR, EVENT, { eventType: 'date' }))).reason).toBe(
      'capability',
    );
    expect(h.port.get().state).toBe('Draft');
  });

  it('stays sent when the expiry cannot be scheduled', async () => {
    await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' });
    h.queues.add.mockRejectedValueOnce(new Error('redis down'));
    await expect(h.service.send(ACTOR, EVENT, { eventType: 'meetup' })).resolves.toMatchObject({
      state: 'Sent',
    });
  });
});

/*
 * ----------------------------------------------------------------- answers
 */

async function sent(
  participants = [participant(PARTICIPANT_A)],
  scheme: 'EQUAL' | 'RPS_CHALLENGE' | 'ORGANIZER_ALL' = 'EQUAL',
  type: 'meetup' | 'date' = 'meetup',
): Promise<void> {
  h.port.seed(snapshot({ type, participants }));
  await h.service.setTerms(ACTOR, EVENT, { eventType: type, scheme });
  await h.service.send(ACTOR, EVENT, { eventType: type });
  h.bus.publish.mockClear();
  h.store.transitions.length = 0;
}

describe('respond — answers move the participant and the event (PDD §8.1, §8.2)', () => {
  it('confirms when the only invitee approves, and says so', async () => {
    await sent([participant(PARTICIPANT_A, { userId: GUEST_USER })]);

    expect(await h.service.respond(PARTICIPANT_A, { action: 'approve' })).toEqual({
      eventId: EVENT,
      participantId: PARTICIPANT_A,
      state: 'Confirmed',
      status: 'Accepted',
      roundId: null,
    });
    expect(h.port.get().participants[0]).toMatchObject({ status: 'Accepted', respondedAt: NOW });
    expect(
      h.store.transitions.map((row) => [row.subject, row.fromState, row.toState, row.trigger]),
    ).toEqual([
      ['participant', 'Invited', 'Accepted', 'approve'],
      ['event', 'Sent', 'Confirmed', 'all_accepted'],
    ]);
    expect(published(h.bus)).toEqual(['event.participant.responded', 'event.confirmed']);
    expect(h.bus.publish.mock.calls[0]?.[0]).toMatchObject({
      actor: { type: 'user', id: GUEST_USER },
      payload: { participantId: PARTICIPANT_A, status: 'Accepted', state: 'Confirmed' },
    });
  });

  it('goes Sent → PartiallyAccepted → Confirmed as a group accepts', async () => {
    await sent([participant(PARTICIPANT_A), participant(PARTICIPANT_B)]);

    expect((await h.service.respond(PARTICIPANT_A, { action: 'approve' })).state).toBe(
      'PartiallyAccepted',
    );
    expect(published(h.bus)).toEqual(['event.participant.responded']);
    expect((await h.service.respond(PARTICIPANT_B, { action: 'approve' })).state).toBe('Confirmed');
    expect(
      h.store.transitions.filter((row) => row.subject === 'event').map((row) => row.trigger),
    ).toEqual(['first_accept', 'all_accepted']);
  });

  it('cancels when everyone rejects, and not before', async () => {
    await sent([participant(PARTICIPANT_A), participant(PARTICIPANT_B)]);

    expect((await h.service.respond(PARTICIPANT_A, { action: 'reject' })).state).toBe('Sent');
    expect((await h.service.respond(PARTICIPANT_B, { action: 'reject' })).state).toBe('Cancelled');
    expect(published(h.bus)).not.toContain('event.confirmed');
  });

  it('holds a mixed answer at PartiallyAccepted (q237)', async () => {
    await sent([
      participant(PARTICIPANT_A),
      participant(PARTICIPANT_B),
      participant(PARTICIPANT_C),
    ]);
    await h.service.respond(PARTICIPANT_A, { action: 'approve' });
    await h.service.respond(PARTICIPANT_B, { action: 'reject' });
    expect((await h.service.respond(PARTICIPANT_C, { action: 'approve' })).state).toBe(
      'PartiallyAccepted',
    );
  });

  it('holds an accepted RPS Challenge at PartiallyAccepted for the game (q236)', async () => {
    await sent([participant(PARTICIPANT_A, { userId: GUEST_USER })], 'RPS_CHALLENGE', 'date');
    expect(await h.service.respond(PARTICIPANT_A, { action: 'approve' })).toEqual({
      eventId: EVENT,
      participantId: PARTICIPANT_A,
      state: 'PartiallyAccepted',
      status: 'Accepted',
      roundId: null,
    });
    expect(published(h.bus)).toEqual(['event.participant.responded']);
  });

  it('refuses an answer to a Draft, a terminal event, a second answer and an unknown invitation', async () => {
    h.port.seed(snapshot());
    expect(
      (await refusal(() => h.service.respond(PARTICIPANT_A, { action: 'approve' }))).reason,
    ).toBe('illegal_transition');

    await sent([participant(PARTICIPANT_A), participant(PARTICIPANT_B)]);
    await h.service.respond(PARTICIPANT_A, { action: 'approve' });
    expect(
      (await refusal(() => h.service.respond(PARTICIPANT_A, { action: 'reject' }))).reason,
    ).toBe('illegal_transition');

    // An expired invitation is its own refusal (P46: the link answers 410).
    h.port.seed({ ...h.port.get(), state: 'Expired' });
    expect(
      (await refusal(() => h.service.respond(PARTICIPANT_B, { action: 'approve' }))).reason,
    ).toBe('invitation_expired');
    h.port.seed({ ...h.port.get(), state: 'Cancelled' });
    expect(
      (await refusal(() => h.service.respond(PARTICIPANT_B, { action: 'approve' }))).reason,
    ).toBe('illegal_transition');
    expect((await refusal(() => h.service.respond(CAKE, { action: 'approve' }))).reason).toBe(
      'not_found',
    );
  });
});

/*
 * --------------------------------------------------------- cancel / expire
 */

describe('organizer cancel, via event.cancelled', () => {
  it.each(['Sent', 'PartiallyAccepted', 'Confirmed'] as const)(
    'cancels a %s event once',
    async (state) => {
      h.port.seed(snapshot({ state }));
      expect(await h.service.onEventCancelled(EVENT)).toBe(true);
      expect(h.port.get().state).toBe('Cancelled');
      expect(h.store.transitions).toEqual([
        expect.objectContaining({
          fromState: state,
          toState: 'Cancelled',
          trigger: 'organizer_cancel',
        }),
      ]);
      expect(await h.service.onEventCancelled(EVENT)).toBe(false);
      expect(h.store.transitions).toHaveLength(1);
    },
  );

  it.each(['Draft', 'Cancelled', 'Expired'] as const)('leaves a %s event alone', async (state) => {
    h.port.seed(snapshot({ state }));
    expect(await h.service.onEventCancelled(EVENT)).toBe(false);
    expect(h.port.get().state).toBe(state);
  });

  it('ignores a kind that does not negotiate and an unknown event', async () => {
    h.port.seed(snapshot({ type: 'standard', state: 'Sent' }));
    expect(await h.service.onEventCancelled(EVENT)).toBe(false);
    expect(await h.service.onEventCancelled(CAKE)).toBe(false);
  });

  it('is reached by the listener, which never rethrows', async () => {
    h.port.seed(snapshot({ state: 'Sent' }));
    const listener = new CostShareCancelListener(h.service);
    const envelope = {
      id: 'x',
      name: 'event.cancelled',
      version: 1,
      occurredAt: NOW.toISOString(),
      actor: { type: 'user', id: ACTOR.userId },
      subject: { type: 'event', id: EVENT },
      payload: { eventId: EVENT },
    } as const;
    await listener.onCancelled(envelope as never);
    expect(h.port.get().state).toBe('Cancelled');

    await expect(
      listener.onCancelled({
        ...envelope,
        subject: { type: 'group', id: CAKE },
        payload: {},
      } as never),
    ).resolves.toBeUndefined();

    const failing = new CostShareCancelListener({
      onEventCancelled: async () => {
        throw new Error('database down');
      },
    } as never);
    await expect(failing.onCancelled(envelope as never)).resolves.toBeUndefined();
  });
});

describe('invitation expiry (PDD §8.1 invite_expiry_hours)', () => {
  const expiresAt = new Date(NOW.getTime() - 1_000);
  const job = { eventId: EVENT, expiresAt: expiresAt.toISOString() };

  it.each(['Sent', 'PartiallyAccepted'] as const)(
    'expires a %s event whose time has come',
    async (state) => {
      h.port.seed(snapshot({ state, inviteExpiresAt: expiresAt }));
      expect(await h.service.expire(job)).toBe(true);
      expect(h.port.get().state).toBe('Expired');
      expect(h.store.transitions).toEqual([
        expect.objectContaining({
          toState: 'Expired',
          trigger: 'invite_expired',
          actorKind: 'system',
        }),
      ]);
    },
  );

  it('does nothing before the time, for a stale job, or once the event is settled', async () => {
    const later = new Date(NOW.getTime() + 60_000);
    h.port.seed(snapshot({ state: 'Sent', inviteExpiresAt: later }));
    expect(await h.service.expire({ eventId: EVENT, expiresAt: later.toISOString() })).toBe(false);

    h.port.seed(snapshot({ state: 'Sent', inviteExpiresAt: expiresAt }));
    expect(await h.service.expire({ eventId: EVENT, expiresAt: new Date(0).toISOString() })).toBe(
      false,
    );

    for (const state of ['Draft', 'Confirmed', 'Cancelled', 'Expired'] as const) {
      h.port.seed(snapshot({ state, inviteExpiresAt: expiresAt }));
      // oxlint-disable-next-line no-await-in-loop
      expect(await h.service.expire(job)).toBe(false);
    }
    expect(h.store.transitions).toEqual([]);
  });

  it('is run by the processor for its own job name only', async () => {
    h.port.seed(snapshot({ state: 'Sent', inviteExpiresAt: expiresAt }));
    const processor = new InviteExpiryProcessor({} as never, h.service, h.decisions);
    const handle = (
      processor as unknown as { handle: (job: unknown) => Promise<void> }
    ).handle.bind(processor);

    await handle({ name: 'something-else', data: job });
    expect(h.port.get().state).toBe('Sent');
    await handle({ name: 'invite-expiry', data: job });
    expect(h.port.get().state).toBe('Expired');
  });
});

/*
 * -------------------------------------------------------------------- view
 */

describe('view — who sees the table', () => {
  it('shows the organizer and a participant with an account, and nobody else', async () => {
    h.port.seed(snapshot({ participants: [participant(PARTICIPANT_A, { userId: GUEST_USER })] }));

    const empty = await h.service.view(ACTOR.userId, EVENT);
    expect(empty).toMatchObject({ scheme: null, errors: [], state: 'Draft' });
    expect(empty.rows.map((row) => row.pct)).toEqual([null, null]);

    await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'ORGANIZER_ALL' });
    const guestView = await h.service.view(GUEST_USER, EVENT);
    expect(guestView.rows.map((row) => [row.name, row.pct, row.amountMinor])).toEqual([
      ['Organizer', 100, 4_000],
      ['Guest a01', 0, 0],
    ]);
    expect((await refusal(() => h.service.view(OUTSIDER, EVENT))).reason).toBe('not_found');
  });

  it('leaves out a participant who rejected', async () => {
    await sent([participant(PARTICIPANT_A), participant(PARTICIPANT_B)]);
    await h.service.respond(PARTICIPANT_B, { action: 'reject' });
    const view = await h.service.view(ACTOR.userId, EVENT);
    expect(view.rows.map((row) => row.party)).toEqual(['organizer', PARTICIPANT_A]);
  });
});

/*
 * ------------------------------------------------ P61: challenges and matches
 */

describe('a challenge is two accounts, and a Date Event invitee is a match (P61, RPS-1)', () => {
  it('refuses the RPS Challenge for an invitee with no account — at setTerms, in the view and at send', async () => {
    h.port.seed(snapshot({ type: 'date', participants: [participant(PARTICIPANT_A)] }));
    const error = await refusal(() =>
      h.service.setTerms(ACTOR, EVENT, { eventType: 'date', scheme: 'RPS_CHALLENGE' }),
    );
    expect(codes(error)).toEqual(['participants:invitee_needs_account']);
    expect(error.details?.errors?.[0]?.party).toBe(PARTICIPANT_A);

    // Saved while the invitee was an account, then the row changed: the draft
    // view says so, and send refuses it.
    h.port.seed(snapshot({ type: 'date' }));
    await h.service.setTerms(ACTOR, EVENT, { eventType: 'date', scheme: 'RPS_CHALLENGE' });
    h.port.seed(snapshot({ type: 'date', participants: [participant(PARTICIPANT_A)] }));
    expect((await h.service.view(ACTOR.userId, EVENT)).errors.map((entry) => entry.code)).toEqual([
      'invitee_needs_account',
    ]);
    expect(codes(await refusal(() => h.service.send(ACTOR, EVENT, { eventType: 'date' })))).toEqual(
      ['participants:invitee_needs_account'],
    );
    expect(h.port.get().state).toBe('Draft');
  });

  it('lets a 50-50 Date Event go to a name with an address when the rule is off', async () => {
    h.port.seed(snapshot({ type: 'date', participants: [participant(PARTICIPANT_A)] }));
    await h.service.setTerms(ACTOR, EVENT, { eventType: 'date', scheme: 'FIFTY_FIFTY' });
    await expect(h.service.send(ACTOR, EVENT, { eventType: 'date' })).resolves.toMatchObject({
      state: 'Sent',
    });
  });

  it('asks date_event.require_match again at send, before taking the lock', async () => {
    h.port.seed(snapshot({ type: 'date' }));
    await h.service.setTerms(ACTOR, EVENT, { eventType: 'date', scheme: 'RPS_CHALLENGE' });
    h.config['date_event.require_match'] = true;
    const locksBefore = h.port.locks;

    const error = await refusal(() => h.service.send(ACTOR, EVENT, { eventType: 'date' }));
    expect(codes(error)).toEqual(['participants:invitee_not_a_match']);
    expect(error.details?.errors?.[0]).toMatchObject({
      party: PARTICIPANT_A,
      message: expect.stringContaining('cannot be checked yet'),
    });
    expect(h.port.locks).toBe(locksBefore);
    expect(h.port.get().state).toBe('Draft');
    expect(h.dispatcher.dispatch).not.toHaveBeenCalled();

    const isMatch = vi.fn(async () => true);
    h.matches.register({ name: 'dating', isMatch });
    await expect(h.service.send(ACTOR, EVENT, { eventType: 'date' })).resolves.toMatchObject({
      state: 'Sent',
    });
    expect(isMatch).toHaveBeenCalledWith(ACTOR.userId, GUEST_USER);
  });

  it('never asks about a Meetup Event', async () => {
    h.port.seed(snapshot({ participants: [participant(PARTICIPANT_A)] }));
    h.config['date_event.require_match'] = true;
    await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' });
    await expect(h.service.send(ACTOR, EVENT, { eventType: 'meetup' })).resolves.toMatchObject({
      state: 'Sent',
    });
  });

  it('does not expire an accepted challenge: the event waits on its game', async () => {
    await sent([participant(PARTICIPANT_A, { userId: GUEST_USER })], 'RPS_CHALLENGE', 'date');
    await h.service.respond(PARTICIPANT_A, { action: 'approve' });
    expect(h.port.get().state).toBe('PartiallyAccepted');

    const expiresAt = new Date(NOW.getTime() - 1_000);
    h.port.seed({ ...h.port.get(), inviteExpiresAt: expiresAt });
    h.store.transitions.length = 0;
    expect(await h.service.expire({ eventId: EVENT, expiresAt: expiresAt.toISOString() })).toBe(
      false,
    );
    expect(h.port.get().state).toBe('PartiallyAccepted');
    expect(h.store.transitions).toEqual([]);
  });

  it('still expires a challenge nobody answered', async () => {
    await sent([participant(PARTICIPANT_A, { userId: GUEST_USER })], 'RPS_CHALLENGE', 'date');
    const expiresAt = new Date(NOW.getTime() - 1_000);
    h.port.seed({ ...h.port.get(), inviteExpiresAt: expiresAt });
    expect(await h.service.expire({ eventId: EVENT, expiresAt: expiresAt.toISOString() })).toBe(
      true,
    );
    expect(h.port.get().state).toBe('Expired');
  });
});
