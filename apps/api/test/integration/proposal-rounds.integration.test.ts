/**
 * The counter-proposal loop against a real PostgreSQL (`CS-6`; PDD §8.2, §21;
 * P47 · TASK-047).
 *
 * The real `NegotiationService`, `ProposalDecisionService`, `CostShareStore`,
 * `EventStore` and `EventNegotiationProvider`, answered as HTTP would answer
 * (`translateCostShareError`). What only a database can show:
 *
 * 1. **the loop to max rounds** persists: three `proposal_rounds` rows decided
 *    `rejected` with `decided_by`, a new `invite_token_hash` for each new round,
 *    the participant `Rejected` and the event `Cancelled`, and a fourth counter
 *    refused — with the transition log's rebuilt CHECK accepting every row;
 * 2. **re-validation when the percentage changes** persists: `event_cost_shares`
 *    becomes `CUSTOM` with the negotiated split, `share_pct` moves on every
 *    row, and an accepted participant whose share moved is `Invited` again with
 *    a `terms_changed` log row;
 * 3. **a round lapses** through the `round-expiry` job's path: `expired`, no
 *    `decided_by`, the participant `Rejected`, a `round_expired` log row;
 * 4. **two decisions on one round at the same moment** — the first paused under
 *    the event lock — end as one 200 and one 409, and the round is decided once;
 * 5. the migration: `expires_at` backfilled and defaulted, `decided_by` only on
 *    a person's decision, the erasure contributor forgetting it, and down/up.
 */

import { HttpException } from '@nestjs/common';
import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DateEventMatchRegistry } from '../../src/modules/event/participants/date-event-match.registry.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateCostShareTables1789002700000 } from '../../src/migrations/1789002700000-CreateCostShareTables.js';
import { CostShareOtherCosts1789012870000 } from '../../src/migrations/1789012870000-CostShareOtherCosts.js';
import { CostSharePlannedHeadcount1789012300000 } from '../../src/migrations/1789012300000-CostSharePlannedHeadcount.js';
import { CreateRpsPaymentConfirmations1789012580000 } from '../../src/migrations/1789012580000-CreateRpsPaymentConfirmations.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { CreateInvitationsAndProposalRounds1789002800000 } from '../../src/migrations/1789002800000-CreateInvitationsAndProposalRounds.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { ProposalRoundDecisions1789002900000 } from '../../src/migrations/1789002900000-ProposalRoundDecisions.js';
import { CostShareEvents } from '../../src/modules/costshare/cost-share.events.js';
import { CostShareStore } from '../../src/modules/costshare/cost-share.store.js';
import { CostShareDataRightsContributor } from '../../src/modules/costshare/costshare-data-rights.contributor.js';
import { translateCostShareError } from '../../src/modules/costshare/costshare-errors.js';
import { EstimateService } from '../../src/modules/costshare/estimate/estimate.service.js';
import { NegotiationService } from '../../src/modules/costshare/negotiation/negotiation.service.js';
import { ProposalDecisionService } from '../../src/modules/costshare/negotiation/proposal-decision.service.js';
import { SchemeCatalogService } from '../../src/modules/costshare/schemes/scheme-catalog.service.js';
import type { EventParticipantRow } from '../../src/modules/event/entities/event-children.entity.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { EventNegotiationProvider } from '../../src/modules/event/negotiation/event-negotiation.provider.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a001';
const WINE = 'cccccccc-0000-4000-8000-00000000c001';
const HOUR = 3_600_000;
const ACTOR = { userId: ORGANIZER, entitlement: { userId: ORGANIZER, country: 'DE' } };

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

/** The status and the refusal's `reason`, as `409:illegal_transition`; `200:` on success. */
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

/** Pauses the first locked `participantsFor`, so a transaction holds the event lock. */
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

/** Anything with the negotiation's `respond`: a participant counter-proposes a share. */
async function counter(
  world: { readonly negotiation: NegotiationService },
  participantId: string,
  pct: number,
): Promise<string> {
  const outcome = await world.negotiation.respond(participantId, {
    action: 'counter',
    pct,
    startsAt: null,
    venueId: null,
  });
  return outcome.roundId!;
}

describe('proposal rounds', () => {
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
      await new ProposalRoundDecisions1789002900000().up(runner);
      await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
      // TASK-211: the export reads the loser's "will you pay?" questions.
      await new CreateRpsPaymentConfirmations1789012580000().up(runner);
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
    const bus = { publish: vi.fn(async () => ({})) };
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
      'event.counter.auto_reverify_venue': false,
      'date_event.require_match': false,
    };
    const configStore = { get: async (key: string) => config[key] };
    const venues = {
      pricingOf: async () => null,
      bookingProfile: async () => undefined,
      categoryIdsOf: async () => [],
    };
    const estimates = new EstimateService(
      { getPublic: async (id: string) => ({ id, priceMinor: '4000', currency: 'EUR' }) } as never,
      venues as never,
    );
    const dispatcher = { dispatch: vi.fn(async () => 0) };
    const funnel = { record: vi.fn(async () => undefined) };
    const notifier = {
      decided: vi.fn(async () => undefined),
      roundExpired: vi.fn(async () => undefined),
      eventExpired: vi.fn(async () => undefined),
    };
    const resolver = { can: async () => ({ allowed: true }) };
    const negotiation = new NegotiationService(
      dataSource,
      port,
      store,
      new SchemeCatalogService(
        dataSource,
        store,
        resolver as never,
        {
          record: async () => undefined,
        } as never,
      ),
      estimates,
      configStore as never,
      { add: vi.fn(async () => ({})) } as never,
      new CostShareEvents(bus as never),
      dispatcher as never,
      funnel as never,
      notifier as never,
      new DateEventMatchRegistry(configStore as never),
    );
    const decisions = new ProposalDecisionService(
      dataSource,
      port,
      store,
      negotiation,
      estimates,
      configStore as never,
      venues as never,
      resolver as never,
      new CostShareEvents(bus as never),
      dispatcher as never,
      notifier as never,
      funnel as never,
    );
    return { negotiation, decisions, store, config };
  }

  async function sentEvent(
    world: ReturnType<typeof build>,
    guests: number,
  ): Promise<{ eventId: string; participantIds: string[] }> {
    const [event] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO events (type, status, organizer_user_id, title, starts_at, duration_min,
                           timezone, currency, published_at)
       VALUES ('meetup', 'published', $1, 'Supper', $2, 90, 'Europe/Berlin', 'EUR', now())
       RETURNING id`,
      [ORGANIZER, new Date(Date.now() + 240 * HOUR)],
    );
    const eventId = event!.id;
    await dataSource.query(
      `INSERT INTO event_themes (event_id, product_id, position) VALUES ($1, $2, 0)`,
      [eventId, WINE],
    );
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
          Buffer.from(`g${index}@example.org`),
          `i-${index}-${eventId}`,
          index,
        ],
      );
      participantIds.push(row!.id);
    }
    await world.negotiation.setTerms(ACTOR, eventId, { eventType: 'meetup', scheme: 'EQUAL' });
    await world.negotiation.send(ACTOR, eventId, { eventType: 'meetup' });
    return { eventId, participantIds };
  }

  async function participantRow(
    id: string,
  ): Promise<{ status: string; share_pct: number | null; invite_token_hash: string | null }> {
    const [row] = await dataSource.query<
      { status: string; share_pct: number | null; invite_token_hash: string | null }[]
    >(`SELECT status, share_pct, invite_token_hash FROM event_participants WHERE id = $1`, [id]);
    return row!;
  }

  it('runs the loop to max rounds: rejected rounds, new links, then Rejected and Cancelled', async () => {
    const world = build();
    const { eventId, participantIds } = await sentEvent(world, 1);
    const [guest] = participantIds as [string];
    const hashes = new Set([(await participantRow(guest)).invite_token_hash]);

    for (let round = 1; round <= 3; round += 1) {
      // oxlint-disable-next-line no-await-in-loop
      const roundId = await counter(world, guest, 30);
      // oxlint-disable-next-line no-await-in-loop -- each round follows the last
      const decided = await outcomeOf(() =>
        world.decisions.decide(ACTOR, eventId, roundId, 'reject', { eventType: 'meetup' }),
      );
      expect(decided).toBe('200:');
      // oxlint-disable-next-line no-await-in-loop
      hashes.add((await participantRow(guest)).invite_token_hash);
    }

    const rounds = await dataSource.query<
      { round_no: number; status: string; decided_by: string }[]
    >(
      `SELECT round_no, status, decided_by FROM proposal_rounds WHERE event_id = $1 ORDER BY round_no`,
      [eventId],
    );
    expect(rounds).toEqual(
      [1, 2, 3].map((n) => ({ round_no: n, status: 'rejected', decided_by: ORGANIZER })),
    );
    // The sent link and one per re-opened round; the last rejection mints none.
    expect(hashes.size).toBe(3);
    expect((await participantRow(guest)).status).toBe('Rejected');
    const [event] = await dataSource.query<{ state: string }[]>(
      `SELECT state FROM events WHERE id = $1`,
      [eventId],
    );
    expect(event?.state).toBe('Cancelled');
    expect(
      await outcomeOf(() =>
        world.negotiation.respond(guest, {
          action: 'counter',
          pct: 40,
          startsAt: null,
          venueId: null,
        }),
      ),
    ).toBe('409:illegal_transition');

    const log = await dataSource.query<{ trigger: string }[]>(
      `SELECT trigger FROM event_state_transitions WHERE participant_id = $1 ORDER BY id`,
      [guest],
    );
    expect(log.map((row) => row.trigger)).toEqual([
      'counter',
      'organizer_reject',
      'counter',
      'organizer_reject',
      'counter',
      'organizer_reject',
    ]);
  });

  it('persists a re-apportioned split and re-invites an acceptance whose share moved', async () => {
    const world = build();
    const { eventId, participantIds } = await sentEvent(world, 3);
    const [a, b, c] = participantIds as [string, string, string];
    await world.negotiation.respond(b, { action: 'approve' });
    const bHash = (await participantRow(b)).invite_token_hash;

    const roundId = await counter(world, a, 10);
    const result = await world.decisions.decide(ACTOR, eventId, roundId, 'approve', {
      eventType: 'meetup',
    });

    expect(result.reinvitedParticipantIds.toSorted()).toEqual([b, c].toSorted());
    const [terms] = await dataSource.query<
      { scheme_code: string; organizer_share_pct: number; custom_shares_json: unknown }[]
    >(
      `SELECT scheme_code, organizer_share_pct, custom_shares_json FROM event_cost_shares WHERE event_id = $1`,
      [eventId],
    );
    expect(terms).toEqual({
      scheme_code: 'CUSTOM',
      organizer_share_pct: 30,
      custom_shares_json: [
        { party: 'organizer', pct: 30 },
        { party: a, pct: 10 },
        { party: b, pct: 30 },
        { party: c, pct: 30 },
      ],
    });
    expect(await participantRow(a)).toMatchObject({ status: 'Accepted', share_pct: 10 });
    const bRow = await participantRow(b);
    expect(bRow).toMatchObject({ status: 'Invited', share_pct: 30 });
    expect(bRow.invite_token_hash).not.toBe(bHash);
    const reinvites = await dataSource.query<{ from_state: string; to_state: string }[]>(
      `SELECT from_state, to_state FROM event_state_transitions WHERE trigger = 'terms_changed' AND participant_id = $1`,
      [b],
    );
    expect(reinvites).toEqual([{ from_state: 'Accepted', to_state: 'Invited' }]);
  });

  it('lapses a due round through the round-expiry path', async () => {
    const world = build();
    const { eventId, participantIds } = await sentEvent(world, 2);
    const [a] = participantIds as [string, string];
    const roundId = await counter(world, a, 30);
    // An UPDATE … RETURNING answers `[rows, affected]` through TypeORM's postgres driver.
    const [dueRows] = await dataSource.query<[{ expires_at: Date }[], number]>(
      `UPDATE proposal_rounds SET expires_at = now() - interval '1 minute' WHERE id = $1 RETURNING expires_at`,
      [roundId],
    );

    expect(
      await world.decisions.expireRound({
        eventId,
        roundId,
        expiresAt: dueRows[0]!.expires_at.toISOString(),
      }),
    ).toBe(true);

    const [round] = await dataSource.query<
      { status: string; decided_by: string | null; decided_at: Date | null }[]
    >(`SELECT status, decided_by, decided_at FROM proposal_rounds WHERE id = $1`, [roundId]);
    expect(round).toMatchObject({ status: 'expired', decided_by: null });
    expect(round?.decided_at).toBeInstanceOf(Date);
    expect((await participantRow(a)).status).toBe('Rejected');
    const lapses = await dataSource.query<{ actor_kind: string }[]>(
      `SELECT actor_kind FROM event_state_transitions WHERE trigger = 'round_expired' AND participant_id = $1`,
      [a],
    );
    expect(lapses).toEqual([{ actor_kind: 'system' }]);
    expect(
      await outcomeOf(() =>
        world.decisions.decide(ACTOR, eventId, roundId, 'approve', { eventType: 'meetup' }),
      ),
    ).toBe('409:illegal_transition');
  });

  it('serialises two decisions on one round: one 200, one 409, one decision', async () => {
    const pausing = new PausingEventStore(dataSource);
    const world = build(pausing);
    const { eventId, participantIds } = await sentEvent(world, 2);
    const roundId = await counter(world, participantIds[0]!, 30);

    pausing.arm();
    const first = outcomeOf(() =>
      world.decisions.decide(ACTOR, eventId, roundId, 'approve', { eventType: 'meetup' }),
    );
    await pausing.reached;
    const second = outcomeOf(() =>
      world.decisions.decide(ACTOR, eventId, roundId, 'reject', { eventType: 'meetup' }),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    pausing.proceed();

    expect(await Promise.all([first, second])).toEqual(['200:', '409:illegal_transition']);
    const decisions = await dataSource.query<{ trigger: string }[]>(
      `SELECT trigger FROM event_state_transitions
        WHERE participant_id = $1 AND trigger LIKE 'organizer_%'`,
      [participantIds[0]],
    );
    expect(decisions).toEqual([{ trigger: 'organizer_approve' }]);
  });

  describe('the migration', () => {
    it('defaults a window, keeps decided_by to a person’s decision, and erasure forgets it', async () => {
      const world = build();
      const { eventId, participantIds } = await sentEvent(world, 1);
      const [row] = await dataSource.query<{ id: string; expires_at: Date }[]>(
        `INSERT INTO proposal_rounds (event_id, participant_id, round_no, kind, proposed_pct)
         VALUES ($1, $2, 1, 'counter', 30) RETURNING id, expires_at`,
        [eventId, participantIds[0]],
      );
      // The previous release inserts without the column (backward compatibility).
      expect(row!.expires_at.getTime()).toBeGreaterThan(Date.now() + 71 * HOUR);

      expect(
        await sqlState(() =>
          dataSource.query(
            `UPDATE proposal_rounds SET status = 'expired', decided_at = now(), decided_by = $1 WHERE id = $2`,
            [ORGANIZER, row!.id],
          ),
        ),
      ).toBe('23514');
      expect(
        await sqlState(() =>
          dataSource.query(`UPDATE proposal_rounds SET expires_at = NULL WHERE id = $1`, [row!.id]),
        ),
      ).toBe('23502');

      await dataSource.query(
        `UPDATE proposal_rounds SET status = 'approved', decided_at = now(), decided_by = $1 WHERE id = $2`,
        [ORGANIZER, row!.id],
      );
      const contributor = new CostShareDataRightsContributor(
        { register: () => undefined } as never,
        dataSource,
        world.store,
      );
      expect((await contributor.exportFor(ORGANIZER)).proposalDecisions).toHaveLength(1);
      // TASK-211: erasure also deletes the person's RPS payment questions (none here).
      expect(await contributor.erase(ORGANIZER)).toEqual({
        removed: { postgres: 0 },
        retained: { postgres: 1 },
      });
      const [after] = await dataSource.query<{ status: string; decided_by: string | null }[]>(
        `SELECT status, decided_by FROM proposal_rounds WHERE id = $1`,
        [row!.id],
      );
      expect(after).toEqual({ status: 'approved', decided_by: null });
    });

    it('refuses an unknown participant trigger and goes down and up', async () => {
      const world = build();
      const { eventId, participantIds } = await sentEvent(world, 1);
      expect(
        await sqlState(() =>
          dataSource.query(
            `INSERT INTO event_state_transitions (event_id, subject, participant_id, from_state, to_state, trigger, actor_kind)
             VALUES ($1, 'participant', $2, 'Accepted', 'Invited', 'made_up', 'system')`,
            [eventId, participantIds[0]],
          ),
        ),
      ).toBe('23514');

      const runner = dataSource.createQueryRunner();
      try {
        // History written under the new triggers survives a rollback of the schema.
        await dataSource.query(
          `INSERT INTO event_state_transitions (event_id, subject, participant_id, from_state, to_state, trigger, actor_kind)
           VALUES ($1, 'participant', $2, 'Accepted', 'Invited', 'terms_changed', 'organizer')`,
          [eventId, participantIds[0]],
        );
        await new ProposalRoundDecisions1789002900000().down(runner);
        const columns = await dataSource.query<{ column_name: string }[]>(
          `SELECT column_name FROM information_schema.columns
            WHERE table_name = 'proposal_rounds' AND column_name = 'expires_at'`,
        );
        expect(columns).toEqual([]);
        await new ProposalRoundDecisions1789002900000().up(runner);
      } finally {
        await runner.release();
      }
      const [row] = await dataSource.query<{ count: number }[]>(
        `SELECT count(*)::int AS count FROM event_state_transitions
          WHERE trigger = 'terms_changed' AND event_id = $1`,
        [eventId],
      );
      expect(row?.count).toBe(1);
    });
  });
});
