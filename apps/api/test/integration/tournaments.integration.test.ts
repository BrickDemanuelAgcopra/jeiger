/**
 * Tournaments against a real PostgreSQL — TASK-244b (`TRN-1`–`TRN-4`; PDD §8.14).
 *
 * The unit suite reads through `FakeTournamentStore`; this proves what only the
 * tables can: the migration seeds the USA Pickleball 2026 ruleset published, a
 * published ruleset is frozen by its trigger, the acceptance flow (publish a
 * doubles division, two free entries, partners accept, the draw locks) writes
 * the rows the store reads back, concurrent registrations confirm exactly the
 * capacity under the division's **advisory lock** (pool size > 1, so the
 * requests really overlap), the audit log is append-only except for erasure,
 * and the erasure contributor detaches a player.
 */

import { randomUUID } from 'node:crypto';

import { configKey, type FlagKey } from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { TournamentStore } from '../../src/modules/tournament/tournament.store.js';
import { TournamentAdmissionService } from '../../src/modules/tournament/tournament-admission.service.js';
import {
  FORMER_PLAYER,
  TournamentDataRightsContributor,
} from '../../src/modules/tournament/tournament-data-rights.contributor.js';
import {
  TournamentGate,
  type TournamentActor,
} from '../../src/modules/tournament/tournament-gate.service.js';
import { TournamentOrganizerService } from '../../src/modules/tournament/tournament-organizer.service.js';
import { TournamentRegistrationService } from '../../src/modules/tournament/tournament-registration.service.js';
import { applyFullSchema } from './support/full-schema.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');

const entrant = (userId: string) => ({ userId, flags: {} });

/** The SQLSTATE a statement failed with, or undefined when it succeeded. */
async function sqlstate(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return (
      (error as { code?: string; driverError?: { code?: string } }).driverError?.code ??
      (error as { code?: string }).code
    );
  }
}

describe('tournaments (TASK-244b)', () => {
  let dataSource: DataSource;
  let store: TournamentStore;
  let organizer: TournamentOrganizerService;
  let registration: TournamentRegistrationService;
  let contributor: TournamentDataRightsContributor;
  const organizerId = randomUUID();
  const actor: TournamentActor = {
    userId: organizerId,
    entitlement: { userId: organizerId, audience: 'organizer' },
    flags: {},
  };

  beforeAll(async () => {
    await applyFullSchema();
    dataSource = new DataSource(
      dataSourceOptionsFrom({
        DATABASE_URL: process.env['DATABASE_URL'] ?? '',
        DATABASE_POOL_MAX: 8,
        OTEL_SERVICE_NAME: 'jeiger-api-integration',
      }),
    );
    await dataSource.initialize();
    store = new TournamentStore(dataSource);
    const flags = new Set<FlagKey>(['tournaments', 'tournaments_pickleball']);
    const gate = new TournamentGate(
      { can: async () => ({ allowed: true }) } as never,
      { isOn: async (key: FlagKey) => flags.has(key) } as never,
    );
    const config = { get: async (key: string) => configKey(key)?.default };
    const admission = new TournamentAdmissionService(store, config as never);
    organizer = new TournamentOrganizerService(store, gate, admission);
    registration = new TournamentRegistrationService(store, gate, admission, config as never, {
      displayNamesOf: async () => new Map(),
    });
    contributor = new TournamentDataRightsContributor(
      { register: () => undefined } as never,
      store,
    );
  }, 240_000);

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
  });

  async function openDivision(input: {
    readonly entryKind: 'singles' | 'doubles';
    readonly capacity: number;
  }): Promise<{ id: string; divisionId: string }> {
    const created = await organizer.create(actor, {
      sport: 'pickleball',
      title: `Open ${randomUUID().slice(0, 8)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-01-16T14:00:00.000Z'),
      endsAt: new Date('2027-01-16T22:00:00.000Z'),
    });
    const withDivision = await organizer.addDivision(actor, created.id, {
      name: input.entryKind,
      entryKind: input.entryKind,
      format: 'round_robin',
      formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
      capacity: input.capacity,
      entryFeeMinor: 0,
    });
    await organizer.publish(actor, created.id, NOW);
    await organizer.openRegistration(actor, created.id);
    return { id: created.id, divisionId: withDivision.divisions[0]?.id ?? '' };
  }

  it('seeds the USA Pickleball 2026 ruleset, published, and freezes it', async () => {
    const [row] = (await dataSource.query(
      `SELECT id, version, status, settings FROM tournament_rulesets WHERE key = 'pickleball_usap_2026'`,
    )) as { id: string; version: number; status: string; settings: { pointsToWin: number } }[];
    expect(row).toMatchObject({ version: 1, status: 'published' });
    expect(row?.settings.pointsToWin).toBe(11);
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_rulesets SET settings = settings || '{"pointsToWin": 15}' WHERE id = $1`,
          [row?.id],
        ),
      ),
    ).toBe('0A000');
    expect(
      await sqlstate(() =>
        dataSource.query(`DELETE FROM tournament_rulesets WHERE id = $1`, [row?.id]),
      ),
    ).toBe('0A000');
  });

  it('publishes a doubles division, registers two teams, and locks the draw', async () => {
    const t = await openDivision({ entryKind: 'doubles', capacity: 8 });
    const [ana, ben, cy, dee] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const first = await registration.register(
      entrant(ana),
      t.id,
      t.divisionId,
      { partnerUserId: ben },
      NOW,
    );
    const second = await registration.register(
      entrant(cy),
      t.id,
      t.divisionId,
      { partnerUserId: dee },
      NOW,
    );
    expect(first.admission).toBe('pending_partner');
    await registration.answerPartner(entrant(ben), t.id, first.id, true, NOW);
    const confirmed = await registration.answerPartner(entrant(dee), t.id, second.id, true, NOW);
    expect(confirmed.admission).toBe('confirmed');

    await organizer.closeRegistration(actor, t.id);
    const locked = await organizer.lockDraw(actor, t.id, NOW);
    expect(locked.status).toBe('draw_locked');
    expect(locked.rulesetSnapshot).toMatchObject({ sport: 'pickleball', pointsToWin: 11 });
    expect(locked.completionGrantAt).toBe(NOW.toISOString());

    const stages = await store.stagesOf(store.pool, t.divisionId);
    expect(stages.map((stage) => [stage.kind, stage.status])).toEqual([
      ['round_robin', 'generated'],
    ]);
    const matches = await store.matchesOf(
      store.pool,
      stages.map((stage) => stage.id),
    );
    expect(matches).toHaveLength(1);
    expect(new Set([matches[0]?.entryA, matches[0]?.entryB])).toEqual(
      new Set([first.id, second.id]),
    );
    expect(matches[0]?.sourceA).toEqual({ kind: 'seed', seed: 1 });
  });

  it('confirms exactly the capacity when six players register at once', async () => {
    const t = await openDivision({ entryKind: 'singles', capacity: 2 });
    // Registrations hold the tournament row FOR SHARE, so they overlap; only the
    // division's advisory lock serialises the capacity count.
    const answers = await Promise.allSettled(
      Array.from({ length: 6 }, async () =>
        registration.register(entrant(randomUUID()), t.id, t.divisionId, {}, NOW),
      ),
    );
    const entries = (await store.entriesOfDivision(store.pool, t.divisionId)).map(
      (entry) => entry.admission,
    );
    expect(answers.every((answer) => answer.status === 'fulfilled')).toBe(true);
    expect(entries.filter((admission) => admission === 'confirmed')).toHaveLength(2);
    expect(entries.filter((admission) => admission === 'waitlisted')).toHaveLength(4);
  });

  it('keeps the audit log append-only, except for erasure forgetting the actor', async () => {
    const t = await openDivision({ entryKind: 'singles', capacity: 4 });
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_audit SET action = 'cancelled' WHERE tournament_id = $1`,
          [t.id],
        ),
      ),
    ).toBe('0A000');
    expect(
      await sqlstate(() =>
        dataSource.query(`DELETE FROM tournament_audit WHERE tournament_id = $1`, [t.id]),
      ),
    ).toBe('0A000');
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE tournament_audit SET actor_user_id = NULL WHERE tournament_id = $1`,
          [t.id],
        ),
      ),
    ).toBeUndefined();
  });

  it('refuses an offered entry with no deadline, and an unknown admission', async () => {
    const t = await openDivision({ entryKind: 'singles', capacity: 4 });
    const entry = await registration.register(entrant(randomUUID()), t.id, t.divisionId, {}, NOW);
    expect(
      await sqlstate(() =>
        dataSource.query(`UPDATE tournament_entries SET admission = 'offered' WHERE id = $1`, [
          entry.id,
        ]),
      ),
    ).toBe('23514');
    expect(
      await sqlstate(() =>
        dataSource.query(`UPDATE tournament_entries SET admission = 'lapsed' WHERE id = $1`, [
          entry.id,
        ]),
      ),
    ).toBe('23514');
  });

  it('exports a player’s entries, then erasure withdraws and detaches them', async () => {
    const t = await openDivision({ entryKind: 'doubles', capacity: 4 });
    const [ana, ben] = [randomUUID(), randomUUID()];
    const entry = await registration.register(
      entrant(ana),
      t.id,
      t.divisionId,
      { partnerUserId: ben },
      NOW,
    );
    await registration.answerPartner(entrant(ben), t.id, entry.id, true, NOW);

    const exported = await contributor.exportFor(ana);
    expect(exported.entries.map((row) => row.entry.id)).toEqual([entry.id]);

    const outcome = await contributor.erase(ana, NOW);
    expect(outcome.retained).toMatchObject({ tournament_entry_members: 1, tournament_entries: 1 });
    const [after] = await store.entriesOfDivision(store.pool, t.divisionId);
    expect(after).toMatchObject({
      admission: 'withdrawn',
      captainUserId: null,
      displayName: FORMER_PLAYER,
    });
    const members = await store.membersOf(store.pool, [entry.id]);
    expect(new Set(members.map((member) => member.userId))).toEqual(new Set([null, ben]));
    // Idempotent: a redelivered erasure finds nothing left to do.
    expect((await contributor.erase(ana, NOW)).retained).toMatchObject({
      tournament_entry_members: 0,
    });
  });

  it('cancels and detaches the tournaments an erased organizer ran', async () => {
    const t = await openDivision({ entryKind: 'singles', capacity: 4 });
    await contributor.erase(organizerId, NOW);
    const row = await store.tournamentById(store.pool, t.id);
    expect(row).toMatchObject({ status: 'cancelled', organizerUserId: null });
    const [division] = await store.divisionsOf(store.pool, t.id);
    expect(division?.status).toBe('cancelled');
  });
});
