/**
 * Cost-share against a real PostgreSQL (`CS-1`..`CS-3`, `CS-7`; PDD §8.1–8.3;
 * P45).
 *
 * The unit specs prove the rules over fakes; this proves what a fake can only
 * imitate:
 *
 * 1. **Concurrent answers serialise on the event row.** Two participants
 *    approve at once through the real `NegotiationService.respond`, with the
 *    first transaction paused after it has locked and read. With `FOR UPDATE`
 *    the second waits, reads the first's acceptance and confirms the event.
 *    Without it both read the other as still invited and the event is left
 *    `PartiallyAccepted` with everyone accepted.
 * 2. **Terms and send write both modules' rows in one transaction**: the
 *    state, the scheme, the estimate and the shares on `events` /
 *    `event_participants`; the terms and the log in cost-share's tables.
 * 3. **The migration's invariants**: the seeded catalogue, two-person schemes
 *    only on a Date Event, country codes, RPS with no share and no override,
 *    `CUSTOM` with its inputs, and an **append-only** transition log (UPDATE,
 *    DELETE and TRUNCATE refused with `0A000`).
 * 4. The migration goes back down and up again.
 */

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
import { EstimateService } from '../../src/modules/costshare/estimate/estimate.service.js';
import { NegotiationService } from '../../src/modules/costshare/negotiation/negotiation.service.js';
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

/**
 * An `EventStore` whose **first** `participantsFor` inside a locked read waits
 * before answering, so the first answer holds its transaction open between
 * reading the list and writing. That is the window the race needs.
 */
class PausingEventStore extends EventStore {
  private armed = false;
  private release: (() => void) | undefined;
  // Declared before `reached` and without an initializer of its own: a later
  // field declaration would reset it to `undefined` after `reached` set it.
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

describe('cost share', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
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
      // P46's columns are on `event_participants`, which the entity now maps;
      // its template fill needs `notification_templates` to exist.
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateInvitationsAndProposalRounds1789002800000().up(runner);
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
    const port = new EventNegotiationProvider(
      eventStore,
      { loadEditable: async () => undefined } as never,
      { open: () => '', seal: () => ({ envelope: Buffer.alloc(0), index: '' }) } as never,
      { updated: vi.fn(async () => undefined) } as never,
    );
    const store = new CostShareStore(dataSource);
    const config: Record<string, unknown> = {
      'costshare.pct_steps': [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
      'event.invite_expiry_hours': 72,
      'event.counter_proposal_max_rounds': 3,
      'date_event.require_match': false,
    };
    const service = new NegotiationService(
      dataSource,
      port,
      store,
      new SchemeCatalogService(
        dataSource,
        store,
        { can: async () => ({ allowed: true }) } as never,
        { record: async () => undefined } as never,
      ),
      new EstimateService(
        {
          getPublic: async (id: string) => ({ id, priceMinor: '4000', currency: 'EUR' }),
        } as never,
        { pricingOf: async () => null } as never,
      ),
      { get: async (key: string) => config[key] } as never,
      { add: vi.fn(async () => ({})) } as never,
      new CostShareEvents({ publish: vi.fn(async () => ({})) } as never),
      { dispatch: vi.fn(async () => 0) } as never,
      { record: vi.fn(async () => undefined) } as never,
      {
        decided: vi.fn(async () => undefined),
        roundExpired: vi.fn(async () => undefined),
        eventExpired: vi.fn(async () => undefined),
      } as never,
      new DateEventMatchRegistry({ get: async (key: string) => config[key] } as never),
    );
    return { service, store };
  }

  async function seedEvent(
    type: 'meetup' | 'date',
    guests: number,
  ): Promise<{
    eventId: string;
    participantIds: string[];
  }> {
    const [event] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO events (type, status, organizer_user_id, title, starts_at, duration_min,
                           timezone, currency, published_at)
       VALUES ($1, 'published', $2, 'Supper', $3, 90, 'Europe/Berlin', 'EUR', now())
       RETURNING id`,
      [type, ORGANIZER, new Date(Date.now() + 72 * HOUR)],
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
        `INSERT INTO event_participants (event_id, user_id, name, created_at)
         VALUES ($1, gen_random_uuid(), $2, now() + make_interval(secs => $3))
         RETURNING id`,
        [eventId, `Guest ${index}`, index],
      );
      participantIds.push(row!.id);
    }
    return { eventId, participantIds };
  }

  async function stateOf(eventId: string): Promise<string> {
    const [row] = await dataSource.query<{ state: string }[]>(
      `SELECT state FROM events WHERE id = $1`,
      [eventId],
    );
    return row!.state;
  }

  describe('a negotiation, written through both modules in one transaction', () => {
    it('stores the terms, sends, and logs the move', async () => {
      const { service } = build();
      const { eventId, participantIds } = await seedEvent('meetup', 2);

      await service.setTerms(ACTOR, eventId, { eventType: 'meetup', scheme: 'EQUAL' });
      const view = await service.send(ACTOR, eventId, { eventType: 'meetup' });

      expect(view.rows.map((row) => row.pct)).toEqual([34, 33, 33]);
      const [event] = await dataSource.query<
        {
          state: string;
          estimated_cost_minor: string;
          max_rounds: number;
          invite_expires_at: Date;
          cost_scheme_id: string;
        }[]
      >(
        `SELECT state, estimated_cost_minor, max_rounds, invite_expires_at, cost_scheme_id FROM events WHERE id = $1`,
        [eventId],
      );
      expect(event).toMatchObject({ state: 'Sent', estimated_cost_minor: '4000', max_rounds: 3 });
      expect(event!.invite_expires_at).toBeInstanceOf(Date);

      const shares = await dataSource.query<{ id: string; share_pct: number }[]>(
        `SELECT id, share_pct FROM event_participants WHERE event_id = $1 ORDER BY created_at`,
        [eventId],
      );
      expect(shares).toEqual([
        { id: participantIds[0], share_pct: 33 },
        { id: participantIds[1], share_pct: 33 },
      ]);

      const [terms] = await dataSource.query<
        {
          scheme_code: string;
          organizer_share_pct: number;
          computed_cost_minor: string;
          scheme_id: string;
        }[]
      >(
        `SELECT scheme_code, organizer_share_pct, computed_cost_minor, scheme_id FROM event_cost_shares WHERE event_id = $1`,
        [eventId],
      );
      expect(terms).toMatchObject({
        scheme_code: 'EQUAL',
        organizer_share_pct: 34,
        computed_cost_minor: '4000',
      });
      expect(terms!.scheme_id).toBe(event!.cost_scheme_id);

      const log = await dataSource.query<
        { from_state: string; to_state: string; trigger: string }[]
      >(
        `SELECT from_state, to_state, trigger FROM event_state_transitions WHERE event_id = $1 ORDER BY id`,
        [eventId],
      );
      expect(log).toEqual([{ from_state: 'Draft', to_state: 'Sent', trigger: 'send' }]);
    });

    it('saves before anybody is invited, refuses to send to nobody, and sends once two are added (TASK-143)', async () => {
      const { service } = build();
      const { eventId } = await seedEvent('meetup', 0);

      const saved = await service.setTerms(ACTOR, eventId, {
        eventType: 'meetup',
        scheme: 'EQUAL',
        plannedHeadcount: 5,
      });
      expect(saved.rows.map((row) => [row.role, row.pct])).toEqual([['organizer', 100]]);
      const [terms] = await dataSource.query<{ scheme_code: string; planned_headcount: number }[]>(
        `SELECT scheme_code, planned_headcount FROM event_cost_shares WHERE event_id = $1`,
        [eventId],
      );
      expect(terms).toEqual({ scheme_code: 'EQUAL', planned_headcount: 5 });

      await expect(service.send(ACTOR, eventId, { eventType: 'meetup' })).rejects.toMatchObject({
        details: { errors: [expect.objectContaining({ code: 'party_count' })] },
      });
      expect(await stateOf(eventId)).toBe('Draft');

      for (const name of ['Ada', 'Grace']) {
        // oxlint-disable-next-line no-await-in-loop -- insertion order is the table's row order
        await dataSource.query(
          `INSERT INTO event_participants (event_id, user_id, name, created_at)
           VALUES ($1, gen_random_uuid(), $2, now())`,
          [eventId, name],
        );
      }
      const sent = await service.send(ACTOR, eventId, { eventType: 'meetup' });
      // Split over the three people on the event, never the five planned.
      expect(sent.rows.map((row) => row.pct)).toEqual([34, 33, 33]);
      expect(sent.plannedHeadcount).toBe(5);
      expect(await stateOf(eventId)).toBe('Sent');
    });

    it('confirms when two participants approve at the same moment', async () => {
      const pausing = new PausingEventStore(dataSource);
      const { service } = build(pausing);
      const { eventId, participantIds } = await seedEvent('meetup', 2);
      await service.setTerms(ACTOR, eventId, { eventType: 'meetup', scheme: 'EQUAL' });
      await service.send(ACTOR, eventId, { eventType: 'meetup' });

      pausing.arm();
      const first = service.respond(participantIds[0]!, { action: 'approve' });
      await pausing.reached;
      const second = service.respond(participantIds[1]!, { action: 'approve' });
      // Give the second transaction time to reach the lock (or, without one, to finish).
      await new Promise((resolve) => setTimeout(resolve, 300));
      pausing.proceed();

      const outcomes = await Promise.all([first, second]);

      expect(outcomes.map((outcome) => outcome.status)).toEqual(['Accepted', 'Accepted']);
      expect(await stateOf(eventId)).toBe('Confirmed');
      const log = await dataSource.query<{ subject: string; to_state: string }[]>(
        `SELECT subject, to_state FROM event_state_transitions
          WHERE event_id = $1 AND subject = 'event' ORDER BY id`,
        [eventId],
      );
      expect(log.map((row) => row.to_state)).toEqual(['Sent', 'PartiallyAccepted', 'Confirmed']);
    });
  });

  describe('the migration', () => {
    it('seeds CS-1’s and CS-2’s schemes, once', async () => {
      const rows = await dataSource.query<
        { event_type: string; code: string; feature_key: string | null }[]
      >(
        `SELECT event_type, code, feature_key FROM cost_share_schemes ORDER BY event_type, position`,
      );
      expect(rows.map((row) => `${row.event_type}:${row.code}`)).toEqual([
        'date:RPS_CHALLENGE',
        'date:ORGANIZER_ALL',
        'date:FIFTY_FIFTY',
        'date:CUSTOM',
        'meetup:ORGANIZER_ALL',
        'meetup:EQUAL',
        'meetup:CUSTOM',
      ]);
      expect(rows.find((row) => row.code === 'RPS_CHALLENGE')?.feature_key).toBe('rps.challenge');
    });

    it('refuses a two-person scheme on a meetup, a duplicate, and a region that is not a code', async () => {
      expect(
        await sqlState(() =>
          dataSource.query(
            `INSERT INTO cost_share_schemes (event_type, code, label) VALUES ('meetup', 'RPS_CHALLENGE', 'x')`,
          ),
        ),
      ).toBe('23514');
      expect(
        await sqlState(() =>
          dataSource.query(
            `INSERT INTO cost_share_schemes (event_type, code, label) VALUES ('meetup', 'EQUAL', 'x')`,
          ),
        ),
      ).toBe('23505');
      expect(
        await sqlState(() =>
          dataSource.query(
            `UPDATE cost_share_schemes SET enabled_regions = '{de}' WHERE code = 'EQUAL'`,
          ),
        ),
      ).toBe('23514');
      expect(
        await sqlState(() =>
          dataSource.query(
            `UPDATE cost_share_schemes SET enabled_regions = '{DE,FR}' WHERE code = 'EQUAL'`,
          ),
        ),
      ).toBe('');
      await dataSource.query(`UPDATE cost_share_schemes SET enabled_regions = '{}'`);
    });

    it('holds RPS to no share and no override, and CUSTOM to its inputs', async () => {
      const { eventId } = await seedEvent('date', 1);
      const scheme = async (code: string) =>
        (
          await dataSource.query<{ id: string }[]>(
            `SELECT id FROM cost_share_schemes WHERE event_type = 'date' AND code = $1`,
            [code],
          )
        )[0]!.id;
      const insert = async (
        code: string,
        organizerPct: number | null,
        override: number | null,
        custom: string | null,
      ) => {
        const schemeId = await scheme(code);
        return sqlState(() =>
          dataSource.query(
            `INSERT INTO event_cost_shares (event_id, scheme_id, scheme_code, organizer_share_pct,
                                            custom_shares_json, computed_cost_minor, override_cost_minor, currency)
             VALUES ($1, $2, $3, $4, $5, 0, $6, 'EUR')`,
            [eventId, schemeId, code, organizerPct, custom, override],
          ),
        );
      };

      expect(await insert('RPS_CHALLENGE', 50, null, null)).toBe('23514');
      expect(await insert('RPS_CHALLENGE', null, 100, null)).toBe('23514');
      expect(await insert('CUSTOM', 50, null, null)).toBe('23514');
      expect(await insert('FIFTY_FIFTY', 50, null, '[]')).toBe('23514');
      expect(await insert('FIFTY_FIFTY', 50, -1, null)).toBe('23514');
      expect(await insert('RPS_CHALLENGE', null, null, null)).toBe('');
    });

    it('keeps the transition log append-only, and each row a real move', async () => {
      const { eventId } = await seedEvent('meetup', 1);
      const add = (
        from: string,
        to: string,
        trigger: string,
        subject = 'event',
        participant: string | null = null,
      ) =>
        sqlState(() =>
          dataSource.query(
            `INSERT INTO event_state_transitions (event_id, subject, participant_id, from_state, to_state, trigger, actor_kind)
             VALUES ($1, $2, $3, $4, $5, $6, 'system')`,
            [eventId, subject, participant, from, to, trigger],
          ),
        );

      expect(await add('Draft', 'Sent', 'send')).toBe('');
      expect(await add('Sent', 'Sent', 'send')).toBe('23514');
      expect(await add('Draft', 'Sent', 'approve')).toBe('23514');
      expect(await add('Invited', 'Accepted', 'approve', 'participant', null)).toBe('23514');
      expect(await add('Invited', 'Accepted', 'approve', 'participant', eventId)).toBe('');

      expect(
        await sqlState(() =>
          dataSource.query(`UPDATE event_state_transitions SET trigger = 'send'`),
        ),
      ).toBe('0A000');
      expect(await sqlState(() => dataSource.query(`DELETE FROM event_state_transitions`))).toBe(
        '0A000',
      );
      expect(await sqlState(() => dataSource.query(`TRUNCATE event_state_transitions`))).toBe(
        '0A000',
      );
    });

    it('holds other costs and Theme quantities to their bounds, and TASK-230’s migrations go down and up', async () => {
      const { eventId } = await seedEvent('meetup', 1);
      await build().service.setTerms(ACTOR, eventId, {
        eventType: 'meetup',
        scheme: 'EQUAL',
        otherCostMinor: 1_500,
      });
      const [stored] = await dataSource.query<{ other: string }[]>(
        `SELECT other_cost_minor::text AS other FROM event_cost_shares WHERE event_id = $1`,
        [eventId],
      );
      expect(stored?.other).toBe('1500');
      expect(
        await sqlState(() =>
          dataSource.query(
            `UPDATE event_cost_shares SET other_cost_minor = -1 WHERE event_id = $1`,
            [eventId],
          ),
        ),
      ).toBe('23514');
      // `seedEvent` gives the event one Theme product, which counts once by default.
      const [theme] = await dataSource.query<{ quantity: number }[]>(
        `SELECT quantity FROM event_themes WHERE event_id = $1`,
        [eventId],
      );
      expect(theme?.quantity).toBe(1);
      for (const [quantity, state] of [
        [0, '23514'],
        [1_000, '23514'],
        [999, ''],
      ] as const) {
        expect(
          // oxlint-disable-next-line no-await-in-loop -- one bound at a time
          await sqlState(() =>
            dataSource.query(`UPDATE event_themes SET quantity = $2 WHERE event_id = $1`, [
              eventId,
              quantity,
            ]),
          ),
        ).toBe(state);
      }

      const runner = dataSource.createQueryRunner();
      const columns = async (table: string, column: string): Promise<number> => {
        const [row] = await dataSource.query<{ count: number }[]>(
          `SELECT count(*)::int AS count FROM information_schema.columns
            WHERE table_name = $1 AND column_name = $2`,
          [table, column],
        );
        return row!.count;
      };
      try {
        await new CostShareOtherCosts1789012870000().down(runner);
        await new EventThemeQuantity1789012860000().down(runner);
        expect(await columns('event_cost_shares', 'other_cost_minor')).toBe(0);
        expect(await columns('event_themes', 'quantity')).toBe(0);
        await new EventThemeQuantity1789012860000().up(runner);
        await new CostShareOtherCosts1789012870000().up(runner);
        expect(await columns('event_cost_shares', 'other_cost_minor')).toBe(1);
        expect(await columns('event_themes', 'quantity')).toBe(1);
      } finally {
        await runner.release();
      }
    });

    it('holds a planned headcount to two or more, and TASK-143’s migration goes down and up', async () => {
      const { eventId } = await seedEvent('meetup', 1);
      await build().service.setTerms(ACTOR, eventId, { eventType: 'meetup', scheme: 'EQUAL' });
      expect(
        await sqlState(() =>
          dataSource.query(
            `UPDATE event_cost_shares SET planned_headcount = 1 WHERE event_id = $1`,
            [eventId],
          ),
        ),
      ).toBe('23514');

      const runner = dataSource.createQueryRunner();
      try {
        await new CostSharePlannedHeadcount1789012300000().down(runner);
        const columns = async (): Promise<number> => {
          const [row] = await dataSource.query<{ count: number }[]>(
            `SELECT count(*)::int AS count FROM information_schema.columns
              WHERE table_name = 'event_cost_shares' AND column_name = 'planned_headcount'`,
          );
          return row!.count;
        };
        expect(await columns()).toBe(0);
        await new CostSharePlannedHeadcount1789012300000().up(runner);
        expect(await columns()).toBe(1);
      } finally {
        await runner.release();
      }
    });

    it('goes down and up again', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        // The log refuses TRUNCATE; the down migration drops it instead.
        await new CreateCostShareTables1789002700000().down(runner);
        const [gone] = await dataSource.query<{ count: number }[]>(
          `SELECT count(*)::int AS count FROM pg_tables WHERE tablename LIKE '%cost_share%' OR tablename = 'event_state_transitions'`,
        );
        expect(gone!.count).toBe(0);
        await new CreateCostShareTables1789002700000().up(runner);
        await new CostShareOtherCosts1789012870000().up(runner);
      } finally {
        await runner.release();
      }
    });
  });
});
