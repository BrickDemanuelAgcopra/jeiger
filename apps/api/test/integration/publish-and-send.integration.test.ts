/* oxlint-disable no-await-in-loop -- rows are seeded in order, one statement at a time. */
/**
 * Send publishes only if the invitations go out — against PostgreSQL and Redis
 * (TASK-170 · `EVT-12`, PRD §12 q1263).
 *
 * The task's acceptance line: **an integration test where the send fails and
 * the quota is unspent.** Everything that decides it is real:
 *
 * - the `events` row, published by the real `EventService` (held: no
 *   `event.published`) and reverted under its row lock by the real
 *   compare-and-set;
 * - the real `NegotiationService.send`, refusing a Meetup whose cost share was
 *   never chosen (400 `invalid`, the commonest refusal the web saw);
 * - the `events.per_month` unit, consumed from a real Redis counter the way
 *   `RequiresGuard` does it and handed back by the real
 *   `EntitlementInterceptor`, whose release is fire-and-forget — so the test
 *   waits for the counter, never for a promise.
 *
 * And the other half: a send that succeeds keeps the unit spent, the event
 * published and `Sent`, and announces `event.published` exactly once.
 */

import { randomUUID } from 'node:crypto';

import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Redis } from 'ioredis';
import { from, lastValueFrom } from 'rxjs';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateCostShareTables1789002700000 } from '../../src/migrations/1789002700000-CreateCostShareTables.js';
import { CostShareOtherCosts1789012870000 } from '../../src/migrations/1789012870000-CostShareOtherCosts.js';
import { CostSharePlannedHeadcount1789012300000 } from '../../src/migrations/1789012300000-CostSharePlannedHeadcount.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { CreateInvitationsAndProposalRounds1789002800000 } from '../../src/migrations/1789002800000-CreateInvitationsAndProposalRounds.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { ProposalRoundDecisions1789002900000 } from '../../src/migrations/1789002900000-ProposalRoundDecisions.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { CostShareEvents } from '../../src/modules/costshare/cost-share.events.js';
import { CostShareStore } from '../../src/modules/costshare/cost-share.store.js';
import { CostShareRejectedError } from '../../src/modules/costshare/costshare-errors.js';
import { EstimateService } from '../../src/modules/costshare/estimate/estimate.service.js';
import { PublishAndSendService } from '../../src/modules/costshare/invitations/publish-and-send.service.js';
import { NegotiationService } from '../../src/modules/costshare/negotiation/negotiation.service.js';
import { SchemeCatalogService } from '../../src/modules/costshare/schemes/scheme-catalog.service.js';
import { EntitlementInterceptor } from '../../src/modules/entitlement/can/entitlement.interceptor.js';
import {
  ENTITLEMENT_CONSUMED,
  type GatedRequest,
} from '../../src/modules/entitlement/can/requires.guard.js';
import {
  QuotaService,
  type QuotaRequest,
} from '../../src/modules/entitlement/quota/quota.service.js';
import { EventAccess } from '../../src/modules/event/access/event-access.service.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { EventService } from '../../src/modules/event/lifecycle/event.service.js';
import { EventNegotiationProvider } from '../../src/modules/event/negotiation/event-negotiation.provider.js';
import { EventSendPublicationProvider } from '../../src/modules/event/negotiation/event-send-publication.provider.js';
import { NetworkEventRules } from '../../src/modules/event/network/network-event-rules.js';
import { OfficialEventRules } from '../../src/modules/event/official/official-event-rules.js';
import { EventOnlineRules } from '../../src/modules/event/online/event-online-rules.js';
import { DateEventMatchRegistry } from '../../src/modules/event/participants/date-event-match.registry.js';
import { FakeConfigStore } from '../modules/business/support/fakes.js';
import { fakeConfig as fakeEventConfig } from '../modules/event/support/event-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const WINE = 'cccccccc-0000-4000-8000-00000000c170';
const HOUR = 3_600_000;

describe('publish-and-send (EVT-12, q1263)', () => {
  let dataSource: DataSource;
  let redis: Redis;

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
      await new NetworkEvents1789009500000().up(runner);
      await new SuggestADate1789004600000().up(runner);
      await new CreateCostShareTables1789002700000().up(runner);
      await new CostShareOtherCosts1789012870000().up(runner);
      await new CreateInvitationsAndProposalRounds1789002800000().up(runner);
      await new ProposalRoundDecisions1789002900000().up(runner);
      await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
      // `EventCostShareRow` declares `planned_headcount` since TASK-143 (the P69 rule).
      await new CostSharePlannedHeadcount1789012300000().up(runner);
    } finally {
      await runner.release();
    }
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
    redis.disconnect();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE events, event_cost_shares CASCADE');
  });

  function world() {
    const organizer = randomUUID();
    const eventStore = new EventStore(dataSource);
    const rbac = { can: vi.fn(async () => false) };
    const groups = {
      contextFor: vi.fn(async () => undefined),
      contextsFor: vi.fn(async () => new Map()),
      activeMemberIds: vi.fn(async () => []),
      isActiveMember: vi.fn(async () => false),
    };
    const networkRules = new NetworkEventRules(
      rbac as never,
      {
        contextFor: async () => undefined,
        contextsFor: async () => new Map(),
        activeGroupIds: async () => [],
      } as never,
      groups as never,
    );
    const access = new EventAccess(
      eventStore,
      rbac as never,
      groups as never,
      networkRules,
      { isAccepted: async () => false, isLive: async () => false } as never,
      { isOn: async () => false } as never,
    );
    const bus = {
      published: vi.fn(async () => undefined),
      updated: vi.fn(async () => undefined),
      cancelled: vi.fn(async () => undefined),
    };
    const audit = {
      record: vi.fn(async (_entry: { action: string }, _manager?: unknown) => undefined),
    };
    const eventConfig = fakeEventConfig({ 'event.min_lead_minutes': 0 });
    const events = new EventService(
      dataSource,
      eventStore,
      access,
      {
        assertAttributes: async () => undefined,
        assertVenueBooking: async () => undefined,
      } as never,
      eventConfig,
      rbac as never,
      audit as never,
      bus as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { assign: async () => [], assignedTo: async () => [] } as never,
      { ancestors: async () => [], get: async () => undefined } as never,
      { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) } as never,
      groups as never,
      { record: async () => undefined } as never,
      new EventOnlineRules(eventConfig),
      { reanchor: async () => undefined, delete: async () => undefined } as never,
      { assertEligible: async () => undefined } as never,
      { displayNamesOf: async () => new Map() } as never,
      new OfficialEventRules({ allowsFeature: async () => true } as never, rbac as never),
      networkRules,
    );
    const series = { afterPublish: vi.fn(async () => undefined) };
    const publication = new EventSendPublicationProvider(events, eventStore, series as never);

    const vault = {
      seal: (_field: string, value: string) => ({ envelope: Buffer.from(value), index: value }),
      open: (_field: string, envelope: Buffer) => envelope.toString(),
    };
    const port = new EventNegotiationProvider(
      eventStore,
      access,
      vault as never,
      { updated: vi.fn(async () => undefined) } as never,
    );
    const store = new CostShareStore(dataSource);
    const config: Record<string, unknown> = {
      'costshare.pct_steps': [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
      'event.invite_expiry_hours': 72,
      'event.counter_proposal_max_rounds': 3,
      'date_event.require_match': false,
    };
    const configStore = { get: async (key: string) => config[key] };
    const products = {
      getPublic: async (id: string) => ({
        id,
        name: 'Riesling',
        priceMinor: '4000',
        currency: 'EUR',
        images: [],
      }),
    };
    const venues = { pricingOf: async () => null, bookingProfile: async () => undefined };
    const dispatcher = { dispatch: vi.fn(async () => undefined) };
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
    const service = new PublishAndSendService(
      negotiation,
      { can: async () => ({ allowed: true }) } as never,
      publication,
    );

    const quotas = new QuotaService(redis, new FakeConfigStore() as never);
    const receipt: QuotaRequest = {
      userId: organizer,
      featureKey: 'events.per_month',
      limit: 3,
      period: 'monthly',
    };
    const interceptor = new EntitlementInterceptor({
      release: async (request: QuotaRequest) => quotas.release(request),
    } as never);
    const actor = { userId: organizer, entitlement: { userId: organizer, country: 'DE' } };

    /** `@Requires('events.per_month')` around the handler: consume first, the interceptor after. */
    async function gatedPublishAndSend(eventId: string): Promise<unknown> {
      const consumed = await quotas.consume(receipt);
      expect(consumed.allowed).toBe(true);
      const request = { [ENTITLEMENT_CONSUMED]: receipt } as GatedRequest;
      const context = {
        switchToHttp: () => ({
          getRequest: () => request,
          getResponse: () => ({ setHeader() {} }),
        }),
      } as unknown as ExecutionContext;
      const next: CallHandler = {
        handle: () => from(service.publishAndSend(actor, eventId, { eventType: 'meetup' })),
      };
      return lastValueFrom(interceptor.intercept(context, next));
    }

    async function used(): Promise<number> {
      const peek = await quotas.peek(receipt);
      return (peek.limit ?? 0) - (peek.remaining ?? 0);
    }

    async function seedDraft(withTerms: boolean): Promise<string> {
      const [event] = await dataSource.query<{ id: string }[]>(
        `INSERT INTO events (type, status, organizer_user_id, title, starts_at, duration_min,
                             timezone, currency)
         VALUES ('meetup', 'draft', $1, 'Supper', $2, 90, 'Europe/Berlin', 'EUR')
         RETURNING id`,
        [organizer, new Date(Date.now() + 96 * HOUR)],
      );
      const eventId = event!.id;
      await dataSource.query(
        `INSERT INTO event_themes (event_id, product_id, position) VALUES ($1, $2, 0)`,
        [eventId, WINE],
      );
      for (const index of [0, 1]) {
        await dataSource.query(
          `INSERT INTO event_participants (event_id, name, email_encrypted, email_index, created_at)
           VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`,
          [
            eventId,
            `Guest ${index}`,
            Buffer.from(`g${index}@example.org`),
            `idx-${index}-${eventId}`,
            index,
          ],
        );
      }
      if (withTerms) await chooseEqual(eventId);
      return eventId;
    }

    async function chooseEqual(eventId: string): Promise<void> {
      await negotiation.setTerms(actor, eventId, { eventType: 'meetup', scheme: 'EQUAL' });
    }

    async function statusOf(
      eventId: string,
    ): Promise<{ status: string; state: string; published_at: Date | null }> {
      const [row] = await dataSource.query<
        { status: string; state: string; published_at: Date | null }[]
      >(`SELECT status, state, published_at FROM events WHERE id = $1`, [eventId]);
      return row!;
    }

    return { gatedPublishAndSend, used, seedDraft, chooseEqual, statusOf, bus, audit, dispatcher };
  }

  it('a refused send leaves the event a draft and events.per_month unspent', async () => {
    const w = world();
    const eventId = await w.seedDraft(false);
    expect(await w.used()).toBe(0);

    const error = await w.gatedPublishAndSend(eventId).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CostShareRejectedError);
    expect((error as CostShareRejectedError).reason).toBe('invalid');

    // Reverted under the row lock, audited as such, and never announced.
    expect(await w.statusOf(eventId)).toMatchObject({
      status: 'draft',
      state: 'Draft',
      published_at: null,
    });
    expect(w.audit.record.mock.calls.map(([entry]) => entry.action)).toEqual([
      'event.publish',
      'event.publish_revert',
    ]);
    expect(w.bus.published).not.toHaveBeenCalled();
    expect(w.dispatcher.dispatch).not.toHaveBeenCalled();
    // The interceptor's release is fire-and-forget: wait for the counter itself.
    await vi.waitFor(async () => expect(await w.used()).toBe(0), { timeout: 5_000 });
  });

  it('a send that goes out keeps the unit spent and announces the publish once', async () => {
    const w = world();
    const eventId = await w.seedDraft(true);

    const view = (await w.gatedPublishAndSend(eventId)) as { state: string };
    expect(view.state).toBe('Sent');
    expect(await w.statusOf(eventId)).toMatchObject({ status: 'published', state: 'Sent' });
    expect((await w.statusOf(eventId)).published_at).toBeInstanceOf(Date);
    expect(w.bus.published).toHaveBeenCalledTimes(1);
    expect(w.dispatcher.dispatch).toHaveBeenCalledTimes(1);
    expect(await w.used()).toBe(1);
  });

  it('after a refusal the same draft sends once its terms are fixed', async () => {
    const w = world();
    const eventId = await w.seedDraft(false);
    await w.gatedPublishAndSend(eventId).catch(() => undefined);
    await vi.waitFor(async () => expect(await w.used()).toBe(0), { timeout: 5_000 });

    // The organizer chooses a scheme and presses Send again: one unit, once.
    await w.chooseEqual(eventId);
    expect(((await w.gatedPublishAndSend(eventId)) as { state: string }).state).toBe('Sent');
    expect(await w.statusOf(eventId)).toMatchObject({ status: 'published', state: 'Sent' });
    expect(await w.used()).toBe(1);
  });
});
