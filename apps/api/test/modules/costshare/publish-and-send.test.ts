/**
 * `PublishAndSendService` — Send publishes only if the invitations go out
 * (TASK-170 · `EVT-12`, PRD §12 q1263).
 *
 * The order is the feature: the send's capability first, then the held
 * publish, then the send, and on a refused send the revert **before** the
 * send's own error is rethrown — a thrown error being what makes
 * `EntitlementInterceptor` hand back the `events.per_month` unit the guard
 * spent. The integration suite proves the same against PostgreSQL and Redis.
 */

import { describe, expect, it } from 'vitest';
import type { CostShareSend, CostShareView, Decision, FeatureKey } from '@jeiger/contracts';

import { CostShareRejectedError } from '../../../src/modules/costshare/costshare-errors.js';
import { PublishAndSendService } from '../../../src/modules/costshare/invitations/publish-and-send.service.js';
import type {
  NegotiationActor,
  NegotiationService,
} from '../../../src/modules/costshare/negotiation/negotiation.service.js';
import type { EntitlementResolver } from '../../../src/modules/entitlement/can/entitlement-resolver.service.js';
import type {
  EventSendPublicationPort,
  HeldPublish,
} from '../../../src/modules/event/negotiation/event-send-publication.port.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000e170';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a170';
const ACTOR: NegotiationActor = {
  userId: ORGANIZER,
  entitlement: { userId: ORGANIZER, country: 'DE' },
};
const PUBLISHED_AT = new Date('2026-10-24T09:00:00.000Z');
const VIEW = { state: 'Sent' } as unknown as CostShareView;

function harness(options: {
  readonly decision?: Decision;
  readonly send?: () => Promise<CostShareView>;
  readonly publish?: () => Promise<HeldPublish>;
}) {
  const calls: string[] = [];
  const asked: FeatureKey[] = [];
  const resolver = {
    can: async (_context: unknown, key: FeatureKey, opts?: { consume?: boolean }) => {
      asked.push(key);
      calls.push(`can:${key}:${opts?.consume === false ? 'peek' : 'consume'}`);
      return options.decision ?? { allowed: true };
    },
  } as unknown as EntitlementResolver;
  const negotiation = {
    send: async (_actor: NegotiationActor, eventId: string, input: CostShareSend) => {
      calls.push(`send:${eventId}:${input.eventType}`);
      return (options.send ?? (async () => VIEW))();
    },
  } as unknown as NegotiationService;
  const publication: EventSendPublicationPort = {
    publishForSend: async (actor, eventId) => {
      calls.push(`publish:${actor.userId}:${eventId}`);
      return (options.publish ?? (async () => ({ eventId, publishedAt: PUBLISHED_AT })))();
    },
    announce: async (userId, held) => {
      calls.push(`announce:${userId}:${held.eventId}:${held.publishedAt.toISOString()}`);
    },
    revert: async (userId, held) => {
      calls.push(`revert:${userId}:${held.eventId}:${held.publishedAt.toISOString()}`);
      return true;
    },
  };
  return {
    calls,
    asked,
    service: new PublishAndSendService(negotiation, resolver, publication),
  };
}

describe('PublishAndSendService', () => {
  it('asks the kind, publishes held, sends and only then announces', async () => {
    const h = harness({});

    await expect(h.service.publishAndSend(ACTOR, EVENT, { eventType: 'meetup' })).resolves.toBe(
      VIEW,
    );
    expect(h.calls).toEqual([
      'can:event.create.meetup:peek',
      `publish:${ORGANIZER}:${EVENT}`,
      `send:${EVENT}:meetup`,
      `announce:${ORGANIZER}:${EVENT}:${PUBLISHED_AT.toISOString()}`,
    ]);
  });

  it("asks the Date Event's own key for a date", async () => {
    const h = harness({});
    await h.service.publishAndSend(ACTOR, EVENT, { eventType: 'date' });
    expect(h.asked).toEqual(['event.create.date']);
  });

  it('reverts the held publish and rethrows the send’s own refusal', async () => {
    const refusal = new CostShareRejectedError('invalid', 'Too few people.', { errors: [] });
    const h = harness({
      send: async () => {
        throw refusal;
      },
    });

    await expect(h.service.publishAndSend(ACTOR, EVENT, { eventType: 'meetup' })).rejects.toBe(
      refusal,
    );
    expect(h.calls).toEqual([
      'can:event.create.meetup:peek',
      `publish:${ORGANIZER}:${EVENT}`,
      `send:${EVENT}:meetup`,
      `revert:${ORGANIZER}:${EVENT}:${PUBLISHED_AT.toISOString()}`,
    ]);
  });

  it('publishes nothing when the kind is refused, in RequiresGuard’s shape', async () => {
    const h = harness({
      decision: { allowed: false, reason: 'plan', upgradePath: 'plus' },
    });

    const error = await h.service
      .publishAndSend(ACTOR, EVENT, { eventType: 'meetup' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CostShareRejectedError);
    expect((error as CostShareRejectedError).reason).toBe('capability');
    expect((error as CostShareRejectedError).details).toEqual({
      featureKey: 'event.create.meetup',
      reason: 'plan',
      upgradePath: 'plus',
    });
    expect(h.calls).toEqual(['can:event.create.meetup:peek']);
  });

  it('sends nothing and reverts nothing when the publish itself is refused', async () => {
    const refused = new Error('409 not a draft');
    const h = harness({
      publish: async () => {
        throw refused;
      },
    });

    await expect(h.service.publishAndSend(ACTOR, EVENT, { eventType: 'meetup' })).rejects.toBe(
      refused,
    );
    expect(h.calls).toEqual(['can:event.create.meetup:peek', `publish:${ORGANIZER}:${EVENT}`]);
  });
});
