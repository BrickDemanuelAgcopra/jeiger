/**
 * The edges of `modules/costshare`: the routes' gates and error mapping, the
 * scheme console, the `EVENT_NEGOTIATION` provider on the event module's side,
 * and the domain events' never-throw rule.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { isFeatureKey } from '@jeiger/contracts';

import { REQUIRES_KEY } from '../../../src/modules/entitlement/can/requires.guard.js';
import {
  AdminCostShareSchemesController,
  toAdminSchemeResponse,
} from '../../../src/modules/costshare/admin-cost-share-schemes.controller.js';
import {
  COST_SHARE_SEND_GATE,
  COST_SHARE_TERMS_GATE,
  CostShareController,
} from '../../../src/modules/costshare/cost-share.controller.js';
import { CostShareEvents } from '../../../src/modules/costshare/cost-share.events.js';
import type { PublishAndSendService } from '../../../src/modules/costshare/invitations/publish-and-send.service.js';
import {
  CostShareRejectedError,
  translateCostShareError,
} from '../../../src/modules/costshare/costshare-errors.js';
import { EventNegotiationProvider } from '../../../src/modules/event/negotiation/event-negotiation.provider.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import { FakeEventStore, eventRow } from '../event/support/event-fakes.js';
import {
  ACTOR,
  EVENT,
  harness,
  ORGANIZER,
  OUTSIDER,
  PARTICIPANT_A,
  snapshot,
} from './support/costshare-fakes.js';

function selectTerms(body: unknown) {
  return COST_SHARE_TERMS_GATE.select({ body });
}

/** What a translated call threw. */
async function thrownBy(error: Error): Promise<unknown> {
  try {
    await translateCostShareError(async () => {
      throw error;
    });
  } catch (caught) {
    return caught;
  }
  return undefined;
}

/** Seals as `sealed:<value>`, so an opened contact is visibly the one stored. */
const FAKE_VAULT = {
  seal: (_field: string, value: string) => ({
    envelope: Buffer.from(`sealed:${value}`),
    index: value,
  }),
  open: (_field: string, envelope: Buffer) => envelope.toString().replace(/^sealed:/u, ''),
};

function negotiationProvider() {
  const store = new FakeEventStore();
  store.seed(eventRow({ id: EVENT, organizerUserId: ORGANIZER, estimatedCostMinor: '1250' }));
  store.themeRows.set(EVENT, ['cccccccc-0000-4000-8000-00000000c001']);
  store.participantRows.set(EVENT, [
    {
      id: PARTICIPANT_A,
      eventId: EVENT,
      userId: null,
      name: 'Ana',
      status: 'Invited',
      sharePct: null,
      respondedAt: null,
      emailEncrypted: Buffer.from('sealed:ana@example.org'),
      phoneEncrypted: null,
      inviteTokenHash: 'a'.repeat(64),
      inviteTokenUsedAt: null,
    },
  ] as never);
  const access = {
    loadEditable: vi.fn(async (userId: string) => {
      if (userId !== ORGANIZER) throw new EventRejectedError('not_found', 'No such event.');
      return store.eventRows.get(EVENT);
    }),
  };
  return {
    store,
    access,
    port: new EventNegotiationProvider(
      store as never,
      access as never,
      FAKE_VAULT as never,
      { updated: vi.fn(async () => undefined) } as never,
    ),
  };
}

describe('the route gates (@Requires selectors)', () => {
  it('gate the terms on rps.challenge for the RPS Challenge and on the kind otherwise', () => {
    const select = selectTerms;
    expect(select({ eventType: 'date', scheme: 'RPS_CHALLENGE' })).toBe('rps.challenge');
    expect(select({ eventType: 'date', scheme: 'FIFTY_FIFTY' })).toBe('event.create.date');
    expect(select({ eventType: 'meetup', scheme: 'CUSTOM' })).toBe('event.create.meetup');
    // Garbage still resolves a catalogued key; the DTO answers the 400.
    expect(select(undefined)).toBe('event.create.meetup');
    expect(select({ eventType: 42 })).toBe('event.create.meetup');
  });

  it('gate the send on the kind', () => {
    expect(COST_SHARE_SEND_GATE.select({ body: { eventType: 'date' } })).toBe('event.create.date');
    expect(COST_SHARE_SEND_GATE.select({ body: { eventType: 'meetup' } })).toBe(
      'event.create.meetup',
    );
  });

  it('name only catalogued keys, and every selectable key is in anyOf', () => {
    for (const gate of [COST_SHARE_TERMS_GATE, COST_SHARE_SEND_GATE]) {
      for (const key of gate.anyOf) expect(isFeatureKey(key)).toBe(true);
    }
    expect(COST_SHARE_TERMS_GATE.anyOf).toContain('rps.challenge');
  });

  it('are attached to exactly the three mutating routes', () => {
    const reflector = new Reflector();
    const proto = CostShareController.prototype;
    expect(reflector.get(REQUIRES_KEY, proto.setTerms)).toBe(COST_SHARE_TERMS_GATE);
    expect(reflector.get(REQUIRES_KEY, proto.send)).toBe(COST_SHARE_SEND_GATE);
    // TASK-170 · `EVT-12`: the publish's quota on the route, the send's kind in the service.
    expect(reflector.get(REQUIRES_KEY, proto.publishAndSend)).toBe('events.per_month');
    expect(reflector.get(REQUIRES_KEY, proto.view)).toBeUndefined();
    expect(reflector.get(REQUIRES_KEY, proto.schemes)).toBeUndefined();
  });
});

/** These cases never reach `publish-and-send`; its own unit file covers it. */
const NO_PUBLISH_AND_SEND = {} as PublishAndSendService;

describe('CostShareController', () => {
  const principal = { id: ORGANIZER } as never;
  const request = { user: { id: ORGANIZER }, geo: { country: 'DE' } } as never;

  it('delegates to the service with the entitlement context the request carries', async () => {
    const h = harness();
    h.port.seed(snapshot());
    const controller = new CostShareController(h.service, NO_PUBLISH_AND_SEND);

    const view = await controller.setTerms(
      principal,
      request,
      { eventId: EVENT },
      {
        eventType: 'meetup',
        scheme: 'CUSTOM',
        shares: [
          { party: 'organizer', pct: 70 },
          { party: PARTICIPANT_A, pct: 30 },
        ],
        estimatedCostOverrideMinor: 5_000,
      },
    );
    expect(view.estimate.effectiveMinor).toBe(5_000);
    expect(view.rows.map((row) => row.amountMinor)).toEqual([3_500, 1_500]);

    expect((await controller.schemes(principal, request, { eventId: EVENT })).items).toHaveLength(
      3,
    );
    expect((await controller.view(principal, { eventId: EVENT })).scheme).toBe('CUSTOM');
    expect(
      (await controller.send(principal, request, { eventId: EVENT }, { eventType: 'meetup' }))
        .state,
    ).toBe('Sent');
  });

  it('answers 400 with the field errors, 409 once sent, 404 for a stranger', async () => {
    const h = harness();
    h.port.seed(snapshot({ type: 'date' }));
    const controller = new CostShareController(h.service, NO_PUBLISH_AND_SEND);

    const bad = await controller
      .setTerms(
        principal,
        request,
        { eventId: EVENT },
        {
          eventType: 'date',
          scheme: 'RPS_CHALLENGE',
          shares: [{ party: 'organizer', pct: 100 }],
        },
      )
      .catch((error: unknown) => error);
    expect(bad).toBeInstanceOf(BadRequestException);
    expect((bad as BadRequestException).getResponse()).toMatchObject({
      reason: 'invalid',
      errors: [{ field: 'shares', code: 'unexpected_input' }],
    });

    h.port.seed(snapshot({ type: 'date', state: 'Sent' }));
    await expect(
      controller.setTerms(
        principal,
        request,
        { eventId: EVENT },
        {
          eventType: 'date',
          scheme: 'FIFTY_FIFTY',
        },
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      controller.view({ id: OUTSIDER } as never, { eventId: EVENT }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('translateCostShareError', () => {
  it('maps every reason, and lets anything else through', async () => {
    const run = thrownBy;

    expect(await run(new CostShareRejectedError('not_found', 'x'))).toBeInstanceOf(
      NotFoundException,
    );
    expect(await run(new CostShareRejectedError('illegal_transition', 'x'))).toBeInstanceOf(
      ConflictException,
    );
    const forbidden = await run(
      new CostShareRejectedError('capability', 'x', {
        reason: 'plan',
        featureKey: 'rps.challenge',
      }),
    );
    expect(forbidden).toBeInstanceOf(ForbiddenException);
    expect((forbidden as ForbiddenException).getResponse()).toMatchObject({ reason: 'plan' });
    expect(await run(new CostShareRejectedError('invalid', 'x'))).toBeInstanceOf(
      BadRequestException,
    );
    const other = new Error('boom');
    expect(await run(other)).toBe(other);
  });
});

describe('the scheme console (feature map §12)', () => {
  it('lists every row and edits one inside an audited transaction', async () => {
    const h = harness();
    const controller = new AdminCostShareSchemesController(h.schemes);
    const rps = h.store.scheme('date', 'RPS_CHALLENGE');

    expect((await controller.list()).items).toHaveLength(7);

    const updated = await controller.update(
      { id: ORGANIZER } as never,
      { schemeId: rps.id },
      { enabled: false, enabledRegions: ['FR', 'DE', 'FR'], label: 'RPS', position: 4 },
    );

    expect(updated).toMatchObject({
      enabled: false,
      enabledRegions: ['DE', 'FR'],
      label: 'RPS',
      position: 4,
      featureKey: 'rps.challenge',
      hidesCostInputs: true,
      partySize: 2,
    });
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ORGANIZER,
        action: 'costshare.scheme.update',
        entityType: 'cost_share_scheme',
        entityId: rps.id,
        before: expect.objectContaining({ enabled: true }),
        after: expect.objectContaining({ enabled: false, enabledRegions: ['DE', 'FR'] }),
      }),
      expect.anything(),
    );

    // What the console changed is what an organizer is offered.
    h.port.seed(snapshot({ type: 'date' }));
    expect((await h.service.offered(ACTOR, EVENT)).map((option) => option.code)).not.toContain(
      'RPS_CHALLENGE',
    );
  });

  it('answers 404 for an unknown scheme and treats an uncatalogued key as unavailable', async () => {
    const h = harness();
    const controller = new AdminCostShareSchemesController(h.schemes);
    await expect(
      controller.update(
        { id: ORGANIZER } as never,
        { schemeId: '5c5c5c5c-0000-4000-8000-ffffffffffff' },
        { enabled: false },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    h.store.scheme('meetup', 'EQUAL').featureKey = 'plan.gold';
    h.port.seed(snapshot());
    expect((await h.service.offered(ACTOR, EVENT)).map((option) => option.code)).toEqual([
      'ORGANIZER_ALL',
      'CUSTOM',
    ]);
    expect(toAdminSchemeResponse(h.store.scheme('meetup', 'CUSTOM')).takesPercentages).toBe(true);
  });
});

describe('EVENT_NEGOTIATION (the event module stores what cost-share decides)', () => {
  const provider = negotiationProvider;

  it('hands over a locked snapshot with money as a number', async () => {
    const { store, port } = provider();
    const locked = await port.lockForNegotiation(EVENT, {} as never);
    expect(store.locked).toEqual([EVENT]);
    expect(locked).toMatchObject({
      eventId: EVENT,
      estimatedCostMinor: 1_250,
      participants: [{ id: PARTICIPANT_A, name: 'Ana', status: 'Invited' }],
      themeProductIds: ['cccccccc-0000-4000-8000-00000000c001'],
    });
    expect(await port.snapshot('eeeeeeee-0000-4000-8000-0000000000ff')).toBeUndefined();
    expect(
      await port.lockForNegotiation('eeeeeeee-0000-4000-8000-0000000000ff', {} as never),
    ).toBeUndefined();
  });

  it('writes the state, the terms and each participant’s share as given', async () => {
    const { store, port } = provider();
    const expires = new Date('2026-10-01T00:00:00.000Z');
    await port.applyNegotiation(
      EVENT,
      {
        state: 'Sent',
        costSchemeId: '5c5c5c5c-0000-4000-8000-000000000001',
        estimatedCostMinor: 4_000,
        inviteExpiresAt: expires,
        maxRounds: 3,
        participants: [
          { id: PARTICIPANT_A, sharePct: 50, status: 'Invited' },
          { id: PARTICIPANT_A },
        ],
      },
      {} as never,
    );

    expect(store.eventRows.get(EVENT)).toMatchObject({
      state: 'Sent',
      estimatedCostMinor: '4000',
      inviteExpiresAt: expires,
      maxRounds: 3,
    });
    expect(store.participantRows.get(EVENT)?.[0]).toMatchObject({ sharePct: 50 });

    await port.applyNegotiation(EVENT, { estimatedCostMinor: null }, {} as never);
    expect(store.eventRows.get(EVENT)?.estimatedCostMinor).toBeNull();
  });

  it('answers which event a participant is on, and who may edit', async () => {
    const { port } = provider();
    expect(await port.eventOfParticipant(PARTICIPANT_A)).toBe(EVENT);
    expect(await port.eventOfParticipant('99999999-0000-4000-8000-0000000000ff')).toBeUndefined();
    expect(await port.editableBy(ORGANIZER, EVENT)).toBe(true);
    expect(await port.editableBy(OUTSIDER, EVENT)).toBe(false);
  });

  it('finds an invitation by token hash on this event only, and by account (P46)', async () => {
    const { store, port } = provider();
    expect(await port.participantByInviteToken(EVENT, 'a'.repeat(64))).toBe(PARTICIPANT_A);
    expect(await port.participantByInviteToken(EVENT, 'b'.repeat(64))).toBeUndefined();
    expect(
      await port.participantByInviteToken('eeeeeeee-0000-4000-8000-0000000000ff', 'a'.repeat(64)),
    ).toBeUndefined();

    expect(await port.participantOfUser(EVENT, OUTSIDER)).toBeUndefined();
    store.participantRows.get(EVENT)![0]!.userId = OUTSIDER;
    expect(await port.participantOfUser(EVENT, OUTSIDER)).toBe(PARTICIPANT_A);
  });

  it('reports token state on the snapshot, never the hash, and writes hash and spent-at (P46)', async () => {
    const { store, port } = provider();
    const snap = await port.snapshot(EVENT);
    expect(snap?.participants[0]).toMatchObject({ hasInviteToken: true, inviteTokenUsedAt: null });
    expect(JSON.stringify(snap)).not.toContain('a'.repeat(64));

    const spent = new Date('2026-10-01T00:00:00.000Z');
    await port.applyNegotiation(
      EVENT,
      {
        participants: [
          { id: PARTICIPANT_A, inviteTokenHash: 'c'.repeat(64), inviteTokenUsedAt: spent },
        ],
      },
      {} as never,
    );
    expect(store.participantRows.get(EVENT)?.[0]).toMatchObject({
      inviteTokenHash: 'c'.repeat(64),
      inviteTokenUsedAt: spent,
    });
  });

  it('opens the requested contacts and hands over the invitation facts (P46)', async () => {
    const { port } = provider();
    expect(await port.invitationContacts(EVENT, [PARTICIPANT_A])).toEqual([
      {
        participantId: PARTICIPANT_A,
        userId: null,
        name: 'Ana',
        email: 'ana@example.org',
        phone: null,
      },
    ]);
    expect(await port.invitationContacts(EVENT, [])).toEqual([]);
    expect(await port.invitationFacts(EVENT)).toMatchObject({ durationMin: expect.any(Number) });
    expect(await port.invitationFacts('eeeeeeee-0000-4000-8000-0000000000ff')).toBeUndefined();
  });

  it('lets an unexpected access failure through', async () => {
    const { store } = provider();
    const port = new EventNegotiationProvider(
      store as never,
      { loadEditable: async () => Promise.reject(new Error('database down')) } as never,
      FAKE_VAULT as never,
      { updated: vi.fn(async () => undefined) } as never,
    );
    await expect(port.editableBy(ORGANIZER, EVENT)).rejects.toThrow('database down');
  });
});

describe('CostShareEvents', () => {
  it('publishes ids and state only, as the system when nobody acted', async () => {
    const bus = { publish: vi.fn(async () => ({})) };
    const events = new CostShareEvents(bus as never);
    await events.sent({ eventId: EVENT, actorId: null, state: 'Sent' });
    expect(bus.publish).toHaveBeenCalledWith({
      name: 'event.sent',
      actor: { type: 'system' },
      subject: { type: 'event', id: EVENT },
      payload: { eventId: EVENT, state: 'Sent' },
    });
  });

  it('never fails the move when the bus is down', async () => {
    const events = new CostShareEvents({
      publish: async () => Promise.reject(new Error('redis down')),
    } as never);
    await expect(
      events.confirmed({ eventId: EVENT, actorId: ORGANIZER, state: 'Confirmed' }),
    ).resolves.toBeUndefined();
  });
});
