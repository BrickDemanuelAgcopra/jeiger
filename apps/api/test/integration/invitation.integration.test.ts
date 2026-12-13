/**
 * Invitations against a real PostgreSQL (`CS-4`, `CS-5`, `NOT-2`; PDD §8.4,
 * §15; P46 · TASK-046).
 *
 * TASK-046's acceptance, each through the real `NegotiationService`,
 * `InvitationService`, `InvitationDispatcher`, `EventStore` and
 * `EventNegotiationProvider`, answered as HTTP would answer it
 * (`translateCostShareError`):
 *
 * 1. **expired token → 410**, **reuse → 409**, **forged → 404**;
 * 2. **a Date Event's email contains the product image URLs** — the stored
 *    `notification_templates` row (seeded by the migrations) rendered through
 *    the engine's renderer with the dispatcher's variables;
 * 3. **state transitions on responses** — first accept → `PartiallyAccepted`,
 *    all accept → `Confirmed`, all reject → `Cancelled`;
 *
 * and what only a database can show:
 *
 * 4. **two uses of one link at the same moment** — the first transaction paused
 *    after its locked read — end in one answer and one 409, because the spent
 *    marker is re-read under `FOR UPDATE`;
 * 5. the migration's invariants: SHA-256-shaped hashes only, a spent marker
 *    only beside a hash, one participant per hash platform-wide, a round that
 *    proposes something, the pending/decided pair; the template fill touching
 *    only untouched placeholders; and down/up.
 */

import { HttpException } from '@nestjs/common';
import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DateEventMatchRegistry } from '../../src/modules/event/participants/date-event-match.registry.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateCostShareTables1789002700000 } from '../../src/migrations/1789002700000-CreateCostShareTables.js';
import { CostShareOtherCosts1789012870000 } from '../../src/migrations/1789012870000-CostShareOtherCosts.js';
import { CostSharePlannedHeadcount1789012300000 } from '../../src/migrations/1789012300000-CostSharePlannedHeadcount.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { CreateInvitationsAndProposalRounds1789002800000 } from '../../src/migrations/1789002800000-CreateInvitationsAndProposalRounds.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { ProposalRoundDecisions1789002900000 } from '../../src/migrations/1789002900000-ProposalRoundDecisions.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CostShareEvents } from '../../src/modules/costshare/cost-share.events.js';
import { CostShareStore } from '../../src/modules/costshare/cost-share.store.js';
import { translateCostShareError } from '../../src/modules/costshare/costshare-errors.js';
import { EstimateService } from '../../src/modules/costshare/estimate/estimate.service.js';
import { InvitationContentService } from '../../src/modules/costshare/invitations/invitation-content.service.js';
import {
  InvitationDispatcher,
  type IssuedInvitation,
} from '../../src/modules/costshare/invitations/invitation-dispatcher.service.js';
import { mintInvitationToken } from '../../src/modules/costshare/invitations/invitation-token.js';
import { InvitationService } from '../../src/modules/costshare/invitations/invitation.service.js';
import { NegotiationService } from '../../src/modules/costshare/negotiation/negotiation.service.js';
import { SchemeCatalogService } from '../../src/modules/costshare/schemes/scheme-catalog.service.js';
import type { EventParticipantRow } from '../../src/modules/event/entities/event-children.entity.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { EventNegotiationProvider } from '../../src/modules/event/negotiation/event-negotiation.provider.js';
import { buildRenderValues } from '../../src/modules/notification/pipeline/render-context.js';
import { renderBody } from '../../src/modules/notification/pipeline/renderer.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a001';
const WINE = 'cccccccc-0000-4000-8000-00000000c001';
const CHEESE = 'cccccccc-0000-4000-8000-00000000c002';
const WINE_IMAGE = 'https://cdn.jeiger.com/media/wine/medium.webp';
const CHEESE_IMAGE = 'https://cdn.jeiger.com/media/cheese/medium.webp';
const WEB = 'https://jeiger.com';
const HOUR = 3_600_000;
const ACTOR = { userId: ORGANIZER, entitlement: { userId: ORGANIZER, country: 'DE' } };
const CONTEXT = { region: 'DE' };

async function sqlState(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError) {
      return (error.driverError as { code?: string }).code ?? '';
    }
    throw error;
  }
}

/** The HTTP status a call would answer with, or 200. */
async function statusOf(work: () => Promise<unknown>): Promise<number> {
  try {
    await translateCostShareError(work);
    return 200;
  } catch (error) {
    if (error instanceof HttpException) return error.getStatus();
    throw error;
  }
}

/** The status and the refusal's `reason`, as `409:invitation_used`; `200:` on success. */
async function outcomeOf(work: () => Promise<unknown>): Promise<string> {
  try {
    await translateCostShareError(work);
    return '200:';
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { reason?: string };
      return `${error.getStatus()}:${body.reason ?? ''}`;
    }
    throw error;
  }
}

/** Pauses the first locked `participantsFor`, so a transaction holds its lock. */
class PausingEventStore extends EventStore {
  private armed = false;
  private release: (() => void) | undefined;
  private onReached: (() => void) | undefined;
  readonly reached = new Promise<void>((resolve) => {
    this.onReached = resolve;
  });

  arm(): void {
    this.armed = true;
  }

  proceed(): void {
    this.release?.();
  }

  override async participantsFor(
    eventId: string,
    manager?: EntityManager,
  ): Promise<EventParticipantRow[]> {
    const rows = await super.participantsFor(eventId, manager);
    if (this.armed && manager !== undefined) {
      this.armed = false;
      this.onReached?.();
      await new Promise<void>((resolve) => {
        this.release = resolve;
      });
    }
    return rows;
  }
}

describe('invitations', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateEventDrafts1789001600000().up(runner);
      await new CreateEventTables1789002500000().up(runner);
      await new EventVisibility1789016900000().up(runner);
      await new EventThemeQuantity1789012860000().up(runner);
      await new EventThemeVariant1789018240000().up(runner);
      // P100b: `events.network_id` / `network_group_ids`, which the entity maps.
      await new NetworkEvents1789009500000().up(runner);
      await new SuggestADate1789004600000().up(runner);
      await new CreateCostShareTables1789002700000().up(runner);
      await new CostShareOtherCosts1789012870000().up(runner);
      // TASK-143's `planned_headcount`, which the entity now maps.
      await new CostSharePlannedHeadcount1789012300000().up(runner);
      await new CreateInvitationsAndProposalRounds1789002800000().up(runner);
      // P47's round windows: `ProposalRoundRow` carries `expires_at`.
      await new ProposalRoundDecisions1789002900000().up(runner);
      await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE events, event_cost_shares CASCADE');
  });

  function build(eventStore: EventStore = new EventStore(dataSource)) {
    const vault = {
      seal: (_field: string, value: string) => ({ envelope: Buffer.from(value), index: value }),
      open: (_field: string, envelope: Buffer) => envelope.toString(),
    };
    const port = new EventNegotiationProvider(
      eventStore,
      { loadEditable: async () => undefined } as never,
      vault as never,
      { updated: vi.fn(async () => undefined) } as never,
    );
    const store = new CostShareStore(dataSource);
    const config: Record<string, unknown> = {
      'costshare.pct_steps': [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
      'event.invite_expiry_hours': 72,
      'event.counter_proposal_max_rounds': 3,
      'notification.web_base_url': WEB,
      'date_event.require_match': false,
    };
    const configStore = { get: async (key: string) => config[key] };
    const products = {
      getPublic: async (id: string) => ({
        id,
        name: id === WINE ? 'Riesling' : 'Comté',
        priceMinor: id === WINE ? '4000' : '1500',
        currency: 'EUR',
        images: [`m-${id}`],
      }),
    };
    const media = {
      cardsFor: async (ids: readonly string[]) =>
        new Map(
          ids.map((id) => [
            id,
            { variants: { medium: { url: id === `m-${WINE}` ? WINE_IMAGE : CHEESE_IMAGE } } },
          ]),
        ),
    };
    const venues = { pricingOf: async () => null, bookingProfile: async () => undefined };
    const notifications = {
      trigger: vi.fn(async (_trigger: unknown) => ({ notificationId: 'n', enqueued: 1 })),
    };
    const content = new InvitationContentService(
      port,
      { displayNamesOf: async () => new Map([[ORGANIZER, 'Olivia']]) } as never,
      media as never,
      products as never,
      venues as never,
    );
    const realDispatcher = new InvitationDispatcher(
      port,
      content,
      configStore as never,
      notifications as never,
    );
    // Record the plaintext the send hands over, then send for real.
    const issued: IssuedInvitation[] = [];
    const dispatcher = {
      dispatch: async (...args: Parameters<InvitationDispatcher['dispatch']>) => {
        issued.push(...args[2]);
        return realDispatcher.dispatch(...args);
      },
    };
    const negotiation = new NegotiationService(
      dataSource,
      port,
      store,
      new SchemeCatalogService(
        dataSource,
        store,
        { can: async () => ({ allowed: true }) } as never,
        { record: async () => undefined } as never,
      ),
      new EstimateService(products as never, venues as never),
      configStore as never,
      { add: vi.fn(async () => ({})) } as never,
      new CostShareEvents({ publish: vi.fn(async () => ({})) } as never),
      dispatcher as never,
      { record: vi.fn(async () => undefined) } as never,
      {
        decided: vi.fn(async () => undefined),
        roundExpired: vi.fn(async () => undefined),
        eventExpired: vi.fn(async () => undefined),
      } as never,
      new DateEventMatchRegistry({ get: async (key: string) => config[key] } as never),
    );
    const invitations = new InvitationService(
      port,
      negotiation,
      content,
      store,
      configStore as never,
      venues as never,
    );
    return { negotiation, invitations, notifications, issued };
  }

  async function seedEvent(
    type: 'meetup' | 'date',
    guests: number,
  ): Promise<{ eventId: string; participantIds: string[] }> {
    const [event] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO events (type, status, organizer_user_id, title, starts_at, duration_min,
                           timezone, currency, published_at)
       VALUES ($1, 'published', $2, 'Supper', $3, 90, 'Europe/Berlin', 'EUR', now())
       RETURNING id`,
      [type, ORGANIZER, new Date(Date.now() + 96 * HOUR)],
    );
    const eventId = event!.id;
    const themes = type === 'date' ? [WINE, CHEESE] : [WINE];
    for (const [position, productId] of themes.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- position order
      await dataSource.query(
        `INSERT INTO event_themes (event_id, product_id, position) VALUES ($1, $2, $3)`,
        [eventId, productId, position],
      );
    }
    const participantIds: string[] = [];
    for (let index = 0; index < guests; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- insertion order is the table's row order
      const [row] = await dataSource.query<{ id: string }[]>(
        `INSERT INTO event_participants (event_id, name, email_encrypted, email_index, created_at)
         VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
         RETURNING id`,
        [
          eventId,
          `Guest ${index}`,
          Buffer.from(`guest${index}@example.org`),
          `idx-${index}-${eventId}`,
          index,
        ],
      );
      participantIds.push(row!.id);
    }
    return { eventId, participantIds };
  }

  async function sendEvent(
    world: ReturnType<typeof build>,
    type: 'meetup' | 'date',
    guests: number,
    scheme: 'EQUAL' | 'FIFTY_FIFTY' = type === 'date' ? 'FIFTY_FIFTY' : 'EQUAL',
  ) {
    const seeded = await seedEvent(type, guests);
    await world.negotiation.setTerms(ACTOR, seeded.eventId, { eventType: type, scheme });
    await world.negotiation.send(ACTOR, seeded.eventId, { eventType: type });
    const tokenOf = (participantId: string): string => {
      const found = world.issued.find((row) => row.participantId === participantId);
      if (found === undefined) throw new Error(`no token for ${participantId}`);
      return found.token;
    };
    return { ...seeded, tokenOf };
  }

  async function stateOf(eventId: string): Promise<string> {
    const [row] = await dataSource.query<{ state: string }[]>(
      `SELECT state FROM events WHERE id = $1`,
      [eventId],
    );
    return row!.state;
  }

  describe('send', () => {
    it('stores a SHA-256 per participant and never the token', async () => {
      const world = build();
      const { eventId, participantIds, tokenOf } = await sendEvent(world, 'meetup', 2);
      const rows = await dataSource.query<{ id: string; invite_token_hash: string }[]>(
        `SELECT id, invite_token_hash FROM event_participants WHERE event_id = $1 ORDER BY created_at`,
        [eventId],
      );
      expect(rows.map((row) => row.id)).toEqual(participantIds);
      for (const row of rows) expect(row.invite_token_hash).toMatch(/^[0-9a-f]{64}$/u);
      expect(new Set(rows.map((row) => row.invite_token_hash)).size).toBe(2);
      const dump = JSON.stringify(
        await dataSource.query(`SELECT * FROM event_participants WHERE event_id = $1`, [eventId]),
      );
      for (const id of participantIds) expect(dump).not.toContain(tokenOf(id));
      expect(world.notifications.trigger).toHaveBeenCalledTimes(2);
    });
  });

  describe('TASK-046 acceptance', () => {
    it('forged token → 404', async () => {
      const world = build();
      const { eventId, participantIds } = await sendEvent(world, 'meetup', 1);
      const forged = mintInvitationToken().token;
      expect(await statusOf(() => world.invitations.viewByToken(eventId, forged, CONTEXT))).toBe(
        404,
      );
      expect(
        await statusOf(() =>
          world.invitations.respondByToken(
            eventId,
            { action: 'approve', participantId: participantIds[0]!, token: forged },
            CONTEXT,
          ),
        ),
      ).toBe(404);
      expect(await stateOf(eventId)).toBe('Sent');
    });

    it('reuse → 409', async () => {
      const world = build();
      const { eventId, participantIds, tokenOf } = await sendEvent(world, 'meetup', 2);
      const body = {
        action: 'reject' as const,
        participantId: participantIds[0]!,
        token: tokenOf(participantIds[0]!),
      };
      expect(await statusOf(() => world.invitations.respondByToken(eventId, body, CONTEXT))).toBe(
        200,
      );
      expect(
        await outcomeOf(() =>
          world.invitations.respondByToken(eventId, { ...body, action: 'approve' }, CONTEXT),
        ),
      ).toBe('409:invitation_used');
      expect(
        await statusOf(() => world.invitations.viewByToken(eventId, body.token, CONTEXT)),
      ).toBe(409);
      const [row] = await dataSource.query<{ status: string; invite_token_used_at: Date | null }[]>(
        `SELECT status, invite_token_used_at FROM event_participants WHERE id = $1`,
        [participantIds[0]],
      );
      expect(row).toMatchObject({ status: 'Rejected', invite_token_used_at: expect.any(Date) });
    });

    it('expired token → 410', async () => {
      const world = build();
      const { eventId, participantIds, tokenOf } = await sendEvent(world, 'meetup', 1);
      await dataSource.query(
        `UPDATE events SET invite_expires_at = now() - interval '1 minute' WHERE id = $1`,
        [eventId],
      );
      const token = tokenOf(participantIds[0]!);
      expect(await statusOf(() => world.invitations.viewByToken(eventId, token, CONTEXT))).toBe(
        410,
      );
      expect(
        await statusOf(() =>
          world.invitations.respondByToken(
            eventId,
            { action: 'approve', participantId: participantIds[0]!, token },
            CONTEXT,
          ),
        ),
      ).toBe(410);
      expect(await stateOf(eventId)).toBe('Sent');
    });

    it('a Date Event’s email contains the product image URLs', async () => {
      const world = build();
      const { eventId } = await sendEvent(world, 'date', 1);

      const trigger = world.notifications.trigger.mock.calls[0]?.[0] as {
        templateKey: string;
        variables: Record<string, unknown>;
      };
      expect(trigger.templateKey).toBe('new.event_invitation');

      const [template] = await dataSource.query<{ body: string; enabled: boolean }[]>(
        `SELECT body, enabled FROM notification_templates
          WHERE key = 'new.event_invitation' AND channel = 'email' AND locale = 'en'`,
      );
      expect(template?.enabled).toBe(true);
      const email = await renderBody(
        'new.event_invitation:email:en:v0',
        template!.body,
        buildRenderValues(
          trigger.variables,
          {
            siteName: 'JEIGER',
            deepLink: `${WEB}/events/${eventId}/invitation`,
            deepLinkApp: `jeiger://events/${eventId}/invitation`,
            unsubscribeUrl: '',
            displayName: 'there',
            subject: 'Olivia invited you to Supper',
          },
          {},
        ),
        'email',
      );
      expect(email.isHtml).toBe(true);
      expect(email.body).toContain(WINE_IMAGE);
      expect(email.body).toContain(CHEESE_IMAGE);
      expect(email.body).toContain(`${WEB}/i/${eventId}?t=`);
    });

    it('state transitions: first accept → PartiallyAccepted, all accept → Confirmed', async () => {
      const world = build();
      const { eventId, participantIds, tokenOf } = await sendEvent(world, 'meetup', 2);
      const [a, b] = participantIds as [string, string];
      await world.invitations.respondByToken(
        eventId,
        { action: 'approve', participantId: a, token: tokenOf(a) },
        CONTEXT,
      );
      expect(await stateOf(eventId)).toBe('PartiallyAccepted');
      await world.invitations.respondByToken(
        eventId,
        { action: 'approve', participantId: b, token: tokenOf(b) },
        CONTEXT,
      );
      expect(await stateOf(eventId)).toBe('Confirmed');
      const log = await dataSource.query<{ to_state: string }[]>(
        `SELECT to_state FROM event_state_transitions WHERE event_id = $1 AND subject = 'event' ORDER BY id`,
        [eventId],
      );
      expect(log.map((row) => row.to_state)).toEqual(['Sent', 'PartiallyAccepted', 'Confirmed']);
    });

    it('state transitions: all reject → Cancelled', async () => {
      const world = build();
      const { eventId, participantIds, tokenOf } = await sendEvent(world, 'meetup', 2);
      for (const id of participantIds) {
        // oxlint-disable-next-line no-await-in-loop -- answers in order
        await world.invitations.respondByToken(
          eventId,
          { action: 'reject', participantId: id, token: tokenOf(id) },
          CONTEXT,
        );
      }
      expect(await stateOf(eventId)).toBe('Cancelled');
    });

    it('a counter-proposal writes a proposal_rounds row', async () => {
      const world = build();
      const { eventId, participantIds, tokenOf } = await sendEvent(world, 'meetup', 1);
      const startsAt = new Date(Date.now() + 120 * HOUR).toISOString();
      const result = await world.invitations.respondByToken(
        eventId,
        {
          action: 'counter',
          participantId: participantIds[0]!,
          token: tokenOf(participantIds[0]!),
          pct: 40,
          startsAt,
        },
        CONTEXT,
      );
      const [round] = await dataSource.query<Record<string, unknown>[]>(
        `SELECT id, round_no, kind, status, proposed_pct, proposed_starts_at, proposed_venue_id
           FROM proposal_rounds WHERE participant_id = $1`,
        [participantIds[0]],
      );
      expect(round).toMatchObject({
        id: result.roundId,
        round_no: 1,
        kind: 'counter',
        status: 'pending',
        proposed_pct: 40,
        proposed_venue_id: null,
      });
      expect((round!['proposed_starts_at'] as Date).toISOString()).toBe(startsAt);
      expect(result.participantStatus).toBe('CounterProposed');
    });
  });

  describe('the lock', () => {
    it('lets exactly one of two simultaneous uses of one link through; the other is a 409', async () => {
      const pausing = new PausingEventStore(dataSource);
      const world = build(pausing);
      const { eventId, participantIds, tokenOf } = await sendEvent(world, 'meetup', 2);
      const body = {
        action: 'approve' as const,
        participantId: participantIds[0]!,
        token: tokenOf(participantIds[0]!),
      };

      pausing.arm();
      const first = outcomeOf(() => world.invitations.respondByToken(eventId, body, CONTEXT));
      await pausing.reached;
      const second = outcomeOf(() =>
        world.invitations.respondByToken(eventId, { ...body, action: 'reject' }, CONTEXT),
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      pausing.proceed();

      // The spent marker, read under the lock, is what refuses the second use —
      // not merely the participant no longer being `Invited`.
      expect(await Promise.all([first, second])).toEqual(['200:', '409:invitation_used']);
      const [row] = await dataSource.query<{ status: string }[]>(
        `SELECT status FROM event_participants WHERE id = $1`,
        [participantIds[0]],
      );
      expect(row?.status).toBe('Accepted');
      const answers = await dataSource.query<{ count: number }[]>(
        `SELECT count(*)::int AS count FROM event_state_transitions
          WHERE participant_id = $1 AND subject = 'participant'`,
        [participantIds[0]],
      );
      expect(answers[0]?.count).toBe(1);
    });
  });

  describe('the migration', () => {
    it('refuses a non-SHA-256 hash, a spent marker without a hash, and a shared hash', async () => {
      const { participantIds } = await seedEvent('meetup', 2);
      const [a, b] = participantIds as [string, string];
      expect(
        await sqlState(() =>
          dataSource.query(
            `UPDATE event_participants SET invite_token_hash = 'plaintext' WHERE id = $1`,
            [a],
          ),
        ),
      ).toBe('23514');
      expect(
        await sqlState(() =>
          dataSource.query(
            `UPDATE event_participants SET invite_token_used_at = now() WHERE id = $1`,
            [a],
          ),
        ),
      ).toBe('23514');
      const hash = 'f'.repeat(64);
      await dataSource.query(`UPDATE event_participants SET invite_token_hash = $2 WHERE id = $1`, [
        a,
        hash,
      ]);
      expect(
        await sqlState(() =>
          dataSource.query(`UPDATE event_participants SET invite_token_hash = $2 WHERE id = $1`, [
            b,
            hash,
          ]),
        ),
      ).toBe('23505');
    });

    it('refuses a round that proposes nothing, a duplicate round, and an undecided decision', async () => {
      const { eventId, participantIds } = await seedEvent('meetup', 1);
      const insert = (values: string) =>
        dataSource.query(
          `INSERT INTO proposal_rounds (event_id, participant_id, round_no, kind, proposed_pct, status, decided_at)
           VALUES ($1, $2, ${values})`,
          [eventId, participantIds[0]],
        );
      expect(await sqlState(() => insert(`1, 'counter', NULL, 'pending', NULL`))).toBe('23514');
      expect(await sqlState(() => insert(`1, 'counter', 101, 'pending', NULL`))).toBe('23514');
      expect(await sqlState(() => insert(`1, 'barter', 40, 'pending', NULL`))).toBe('23514');
      expect(await sqlState(() => insert(`1, 'counter', 40, 'approved', NULL`))).toBe('23514');
      expect(await sqlState(() => insert(`1, 'counter', 40, 'pending', now()`))).toBe('23514');
      expect(await sqlState(() => insert(`1, 'counter', 40, 'pending', NULL`))).toBe('');
      expect(await sqlState(() => insert(`1, 'counter', 50, 'pending', NULL`))).toBe('23505');
    });

    it('filled the three templates, and fills only a placeholder nobody has touched', async () => {
      const rows = await dataSource.query<{ key: string; channel: string; enabled: boolean }[]>(
        `SELECT key, channel, enabled FROM notification_templates
          WHERE key IN ('new.event_invitation', 'new.event_counter_proposal', 'new.event_decision')
          ORDER BY key, channel`,
      );
      expect(rows.length).toBe(10);
      expect(rows.every((row) => row.enabled)).toBe(true);

      // An administrator emptied and disabled one: a re-run must leave it be.
      await dataSource.query(
        `UPDATE notification_templates SET body = '', enabled = false, version = 1,
                updated_by = $1 WHERE key = 'new.event_decision' AND channel = 'push'`,
        [ORGANIZER],
      );
      const runner = dataSource.createQueryRunner();
      try {
        await new ProposalRoundDecisions1789002900000().down(runner);
        await new CreateInvitationsAndProposalRounds1789002800000().down(runner);
        await new CreateInvitationsAndProposalRounds1789002800000().up(runner);
        await new ProposalRoundDecisions1789002900000().up(runner);
      } finally {
        await runner.release();
      }
      const [edited] = await dataSource.query<{ enabled: boolean; body: string }[]>(
        `SELECT enabled, body FROM notification_templates WHERE key = 'new.event_decision' AND channel = 'push'`,
      );
      expect(edited).toEqual({ enabled: false, body: '' });
      const [table] = await dataSource.query<{ exists: boolean }[]>(
        `SELECT to_regclass('proposal_rounds') IS NOT NULL AS exists`,
      );
      expect(table?.exists).toBe(true);
    });
  });
});
