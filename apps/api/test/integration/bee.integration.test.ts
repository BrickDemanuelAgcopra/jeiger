/**
 * Dates powered by Bee against PostgreSQL (P105b · `DATE-7`; ADR-161).
 *
 * The acceptance: **cohort gating (invite + geo)**, and **proposals never
 * offered outside the cohort**. Both are proved here with the *real*
 * `FlagsService` (a `beta` row with an invite list and countries), the real
 * `ExperimentsService` running a `bee_pilot` experiment, and the real
 * `evaluateFlag` underneath — so the gate tested is the gate that runs.
 *
 * Also what only a database proves: the migration and its CHECKs, a match
 * with `origin = 'bee'` made inside the transaction that marks the proposal,
 * the questionnaire CMS's audited lifecycle, two invites at once both kept
 * (the flag's row lock), and erasure from both sides of a proposal and from
 * the invite list.
 *
 * Faked: the candidate pool (`CandidateEngine` — its own suites prove what is
 * eligible), profiles, blocks, the swipe engine's pair check and the model.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  BeeRespondResultSchema,
  configKey,
  type BeeQuestionInput,
  type DatingCandidate,
  type ExperimentInput,
} from '@jeiger/contracts';
import { DataSource, type EntityManager, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type {
  EventBusPublisher,
  PublishDomainEvent,
} from '../../src/infra/event-bus/event-bus.publisher.js';
import type { RedisKeyValue, RedisMultiKeyValue } from '../../src/infra/redis/redis.types.js';
import { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import type { AiEnginePort, AiRunResult } from '../../src/modules/ai/ai.port.js';
import { AiRefusedError } from '../../src/modules/ai/ai.port.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { BeeAdminService } from '../../src/modules/dating/bee/bee-admin.service.js';
import { BeeDataRightsContributor } from '../../src/modules/dating/bee/bee-data-rights.contributor.js';
import { BeePilotGate } from '../../src/modules/dating/bee/bee-pilot.gate.js';
import { BeeService } from '../../src/modules/dating/bee/bee.service.js';
import { BeeStore } from '../../src/modules/dating/bee/bee.store.js';
import { DatingRejectedError } from '../../src/modules/dating/dating-errors.js';
import type { DatingActor } from '../../src/modules/dating/dating.types.js';
import { MatchStore } from '../../src/modules/dating/matches/match.store.js';
import { EarlyAccessRegistry } from '../../src/modules/flags/early-access.registry.js';
import { FeatureFlag } from '../../src/modules/flags/entities/feature-flag.entity.js';
import { ExperimentsService } from '../../src/modules/flags/experiments/experiments.service.js';
import { ExperimentsStore } from '../../src/modules/flags/experiments/experiments.store.js';
import { FlagCohortsDataRightsContributor } from '../../src/modules/flags/flag-cohorts-data-rights.contributor.js';
import { FlagsService } from '../../src/modules/flags/flags.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';

/** TASK-107a · no brand switches anything off here; the brands suite proves the rule. */
const NO_BRAND_FEATURES = { get: async () => [] } as unknown as ConfigStore;

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const ADMIN = 'a2f1c9d4-0000-4000-8000-000000000001';
const id = (n: number): string => `b0b0b0b0-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Invited, in GB — the pilot. */
const ANA = id(1);
const BO = id(2);
const CY = id(3);
/** Invited, but their profile says US. */
const DEE = id(4);
/** Invited, no country anywhere. */
const ED = id(5);
/** In GB, never invited. */
const FAY = id(6);

const INVITED = [ANA, BO, CY, DEE, ED];
const COUNTRY: Record<string, string | null> = {
  [ANA]: 'GB',
  [BO]: 'GB',
  [CY]: 'GB',
  [DEE]: 'US',
  [ED]: null,
  [FAY]: 'GB',
};

const NOW = new Date('2026-10-03T12:00:00.000Z');

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    // oxlint-disable-next-line no-await-in-loop -- in order, once
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

class MemoryRedis implements RedisKeyValue, RedisMultiKeyValue {
  readonly values = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
  async mget(...keys: string[]): Promise<(string | null)[]> {
    return keys.map((key) => this.values.get(key) ?? null);
  }
  async set(key: string, value: string, _ex?: 'EX', _seconds?: number, nx?: 'NX') {
    if (nx === 'NX' && this.values.has(key)) return null;
    this.values.set(key, value);
    return 'OK' as const;
  }
  async del(...keys: string[]): Promise<number> {
    let removed = 0;
    for (const key of keys) if (this.values.delete(key)) removed += 1;
    return removed;
  }
}

const noPublisher = {
  publish: async (input: PublishDomainEvent) => ({ envelope: input, streamId: '1-0' }),
} as unknown as EventBusPublisher;

/** `ConfigStore` over the catalogued defaults. */
const config = {
  get: async (key: string): Promise<unknown> => {
    const definition = configKey(key);
    if (definition === undefined || !('default' in definition))
      throw new Error(`no row for ${key}`);
    return definition.default;
  },
};

/** The pool the People deck would draw — everybody but the viewer, in id order. */
class FakeEngine {
  pool = Object.keys(COUNTRY);
  async recommend(actor: DatingActor): Promise<{ items: DatingCandidate[]; reason: null }> {
    return {
      items: this.pool
        .filter((userId) => userId !== actor.userId)
        .map((userId) => ({ userId, distanceKm: 3 }) as DatingCandidate),
      reason: null,
    };
  }
  async hiddenFrom(): Promise<Set<string>> {
    return new Set();
  }
}

class FakeProfiles {
  async candidateFactsOf(userIds: readonly string[]) {
    return new Map(
      userIds.map((userId) => [
        userId,
        { userId, datingEnabled: true, country: COUNTRY[userId] ?? null } as never,
      ]),
    );
  }
}

/** A scripted model that records what it was sent. */
class ScriptedAi implements Partial<AiEnginePort> {
  readonly sent: Record<string, string>[] = [];
  answer: (variables: Record<string, string>) => string = () => '{"picks": []}';
  refuse = false;

  async run(_key: string, variables: Readonly<Record<string, string>>): Promise<AiRunResult> {
    this.sent.push({ ...variables });
    if (this.refuse) throw new AiRefusedError('unknown_prompt', 'no such prompt');
    return { text: this.answer({ ...variables }) } as AiRunResult;
  }
  async isEnabled(): Promise<boolean> {
    return true;
  }
  async capabilities() {
    return [{ capability: 'chat' as const, available: true }];
  }
}

/** `null` is a request with no country — not `undefined`, which a default would fill. */
const actor = (userId: string, country: string | null = 'GB'): DatingActor => ({
  userId,
  entitlement: { userId, audience: 'consumer', ...(country === null ? {} : { country }) },
});

const experiment = (weights: [number, number]): ExperimentInput => ({
  key: 'bee_pilot_2026_10',
  surface: 'bee_pilot',
  name: 'Bee or the deck',
  description: null,
  variants: [
    { key: 'swipe', weightBps: weights[0] },
    { key: 'bee', weightBps: weights[1] },
  ],
  audience: {},
  trafficPct: 100,
  goal: 'match.created',
});

const refusal = async (run: () => Promise<unknown>): Promise<DatingRejectedError> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof DatingRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

const weekend: BeeQuestionInput = {
  key: 'ideal_weekend',
  kind: 'single',
  prompt: { en: 'Your ideal weekend?' },
  options: [
    { key: 'outdoors', labels: { en: 'Outdoors' } },
    { key: 'city', labels: { en: 'In the city' } },
  ],
  required: true,
  position: 1,
};

describe('Bee', () => {
  let dataSource: DataSource;
  let redis: MemoryRedis;
  let flags: FlagsService;
  let experiments: ExperimentsService;
  let store: BeeStore;
  let admin: BeeAdminService;
  let bee: BeeService;
  let engine: FakeEngine;
  let ai: ScriptedAi;
  let assertSwipeableCalls: string[];

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      // oxlint-disable-next-line no-await-in-loop -- migrations run in order
      for (const migration of await allMigrations()) await migration.up(runner);
    } finally {
      await runner.release();
    }
  }, 300_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    for (const table of [
      'bee_answers',
      'bee_proposals',
      'bee_proposal_runs',
      'matches',
      'experiment_exposures',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await dataSource.query(`DELETE FROM ${table}`);
    }
    await dataSource.query(`DELETE FROM bee_questions`);
    await dataSource.query(`DELETE FROM experiments`);
    await dataSource.query(`DELETE FROM feature_flags`);

    redis = new MemoryRedis();
    const audit = new AuditService(dataSource);
    flags = new FlagsService(
      dataSource.getRepository(FeatureFlag),
      dataSource,
      redis,
      audit,
      noPublisher,
      new EarlyAccessRegistry(),
      NO_BRAND_FEATURES,
    );
    experiments = new ExperimentsService(new ExperimentsStore(dataSource), flags, audit, redis);
    store = new BeeStore(dataSource);
    engine = new FakeEngine();
    ai = new ScriptedAi();
    assertSwipeableCalls = [];
    const matchStore = new MatchStore(dataSource);
    const matches = {
      createFromBee: async (
        input: {
          userA: string;
          userB: string;
          claim: (manager: EntityManager, matchId: string) => Promise<void>;
        },
        now: Date,
      ) =>
        dataSource.transaction(async (manager) => {
          const row = await matchStore.insert(manager, {
            userA: input.userA,
            userB: input.userB,
            firstMover: null,
            firstMoveBypass: false,
            expiresAt: new Date(now.getTime() + 86_400_000),
            createdAt: now,
            origin: 'bee',
            originEventId: null,
          });
          await input.claim(manager, row.id);
          return { match: row, created: true };
        }),
    };
    const swipes = {
      assertSwipeable: async (_actor: DatingActor, targetId: string) => {
        assertSwipeableCalls.push(targetId);
      },
    };
    const names = { displayNamesOf: async () => new Map<string, string>() };
    admin = new BeeAdminService(store, audit, flags, config as never, names, ai as never);
    bee = new BeeService(
      store,
      new BeePilotGate(experiments),
      engine as never,
      swipes as never,
      matches as never,
      config as never,
      new FakeProfiles() as never,
      { blockedIdsFor: async () => [] } as never,
      ai as never,
    );

    // The pilot: invited and in GB (the flag), everybody inside on Bee (the experiment).
    await flags.set('bee_pilot', { state: 'beta', rolloutPct: 0, targeting: {} }, ADMIN);
    await admin.invite(INVITED, ADMIN);
    await admin.setCountries(['GB'], ADMIN);
    await experiments.create(experiment([0, 10_000]), ADMIN);
    await experiments.transition('bee_pilot_2026_10', { action: 'start' }, ADMIN);

    await admin.createQuestion(weekend, ADMIN);
    await admin.transitionQuestion(weekend.key, 'publish', ADMIN, NOW);
    for (const userId of [ANA, BO, CY, DEE, ED, FAY]) {
      // oxlint-disable-next-line no-await-in-loop -- six fixtures
      await store.transaction((manager) =>
        store.upsertAnswers(
          manager,
          userId,
          [{ questionKey: weekend.key, value: ['outdoors'] }],
          NOW,
        ),
      );
    }
  });

  describe('cohort gating (invite + geo)', () => {
    it('offers Bee to an invited person in a pilot country, and to nobody else', async () => {
      expect((await bee.home(actor(ANA))).offered).toBe(true);
      // Never invited, in GB.
      expect(await bee.home(actor(FAY))).toEqual({ offered: false });
      // Invited, asking from the US.
      expect(await bee.home(actor(ANA, 'US'))).toEqual({ offered: false });
      // Invited, with no country on the request.
      expect(await bee.home(actor(ANA, null))).toEqual({ offered: false });
    });

    it('refuses everything but the home outside the cohort, and draws nothing', async () => {
      expect((await refusal(async () => bee.proposals(actor(FAY), NOW))).details).toMatchObject({
        reason: 'flag',
      });
      expect(
        (
          await refusal(async () =>
            bee.saveAnswers(actor(FAY), {
              answers: [{ questionKey: weekend.key, value: ['city'] }],
            }),
          )
        ).details,
      ).toMatchObject({ reason: 'flag' });
      expect(await dataSource.query(`SELECT * FROM bee_proposal_runs`)).toEqual([]);
      expect(await dataSource.query(`SELECT * FROM bee_proposals`)).toEqual([]);
      // Somebody outside the cohort is in no arm, so nothing was logged for them.
      expect(
        await dataSource.query(`SELECT user_id FROM experiment_exposures WHERE user_id = $1`, [
          FAY,
        ]),
      ).toEqual([]);
    });

    it('proposes only people in the pilot: never the uninvited, the wrong country or no country', async () => {
      const page = await bee.proposals(actor(ANA), NOW);

      const offered = page.items.map((item) => item.counterpartId).toSorted();
      expect(offered).toEqual([BO, CY].toSorted());
      expect(offered).not.toContain(DEE); // invited, US profile
      expect(offered).not.toContain(ED); // invited, no country
      expect(offered).not.toContain(FAY); // GB, never invited
      expect(page.items.every((item) => item.rankedBy === 'answers')).toBe(true);
      // Not merely hidden on read: no row offering anybody outside the pilot was written.
      const stored = (await dataSource.query(
        `SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS other FROM bee_proposals`,
        [ANA],
      )) as { other: string }[];
      expect(stored.map((row) => row.other).toSorted()).toEqual([BO, CY].toSorted());
    });

    it('keeps the swipe arm out too: the cohort split 50/50 offers Bee to the bee arm alone', async () => {
      await experiments.transition('bee_pilot_2026_10', { action: 'conclude' }, ADMIN);
      await experiments.create({ ...experiment([5_000, 5_000]), key: 'bee_pilot_half' }, ADMIN);
      await experiments.transition('bee_pilot_half', { action: 'start' }, ADMIN);

      const arms = new Map<string, string | null>();
      for (const userId of [ANA, BO, CY]) {
        // oxlint-disable-next-line no-await-in-loop -- three people
        arms.set(userId, await experiments.assignmentFor('bee_pilot', { userId, country: 'GB' }));
      }
      for (const [userId, arm] of arms) {
        // oxlint-disable-next-line no-await-in-loop -- three people
        expect((await bee.home(actor(userId))).offered).toBe(arm === 'bee');
      }
      const beeArm = [...arms].find(([, arm]) => arm === 'bee')?.[0];
      if (beeArm !== undefined) {
        const page = await bee.proposals(actor(beeArm), NOW);
        for (const item of page.items) expect(arms.get(item.counterpartId)).toBe('bee');
      }
    });

    it('offers nothing with the flag off or with no running experiment', async () => {
      await experiments.transition('bee_pilot_2026_10', { action: 'pause' }, ADMIN);
      expect(await bee.home(actor(ANA))).toEqual({ offered: false });
      await experiments.transition('bee_pilot_2026_10', { action: 'resume' }, ADMIN);
      expect((await bee.home(actor(ANA))).offered).toBe(true);

      await flags.update('bee_pilot', (record) => ({ ...record, state: 'disabled' }), ADMIN);
      expect(await bee.home(actor(ANA))).toEqual({ offered: false });
    });

    it('hides a proposal whose other person left the cohort, and refuses accepting it', async () => {
      const page = await bee.proposals(actor(ANA), NOW);
      const toBo = page.items.find((item) => item.counterpartId === BO);
      expect(toBo).toBeDefined();

      await admin.uninvite(BO, ADMIN);
      const after = await bee.proposals(actor(ANA), NOW);
      expect(after.items.map((item) => item.counterpartId)).not.toContain(BO);
      expect(
        (await refusal(async () => bee.respond(actor(ANA), toBo!.id, 'accept', NOW))).reason,
      ).toBe('not_found');
      // Filtered, never deleted: invited again, it is back.
      await admin.invite([BO], ADMIN);
      expect(
        (await bee.proposals(actor(ANA), NOW)).items.map((item) => item.counterpartId),
      ).toContain(BO);
    });
  });

  describe('proposals', () => {
    it('draws a day once; a second read lists what is there', async () => {
      const first = await bee.proposals(actor(ANA), NOW);
      const again = await bee.proposals(actor(ANA), NOW);
      expect(again.items.map((item) => item.id)).toEqual(first.items.map((item) => item.id));
      expect(await dataSource.query(`SELECT user_id FROM bee_proposal_runs`)).toEqual([
        { user_id: ANA },
      ]);
    });

    it('lets the model choose, from answers alone, and records its reason', async () => {
      ai.answer = (variables) => {
        const tag = /C(\d+):/u.exec(variables['candidates'] ?? '')?.[0]?.slice(0, -1) ?? 'C1';
        return JSON.stringify({
          picks: [
            { tag, reason: 'You both want to be outdoors.' },
            { tag: 'C9', reason: 'x' },
          ],
        });
      };
      const page = await bee.proposals(actor(ANA), NOW);

      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        rankedBy: 'model',
        reason: 'You both want to be outdoors.',
      });
      // What the vendor was sent: catalogue labels, never an id.
      const sent = JSON.stringify(ai.sent);
      expect(sent).toContain('Your ideal weekend?: Outdoors');
      for (const userId of Object.keys(COUNTRY)) expect(sent).not.toContain(userId);
    });

    it('ranks by answers when the model cannot answer', async () => {
      ai.refuse = true;
      const page = await bee.proposals(actor(ANA), NOW);
      expect(page.items.length).toBeGreaterThan(0);
      expect(page.items.every((item) => item.rankedBy === 'answers' && item.reason === null)).toBe(
        true,
      );
    });

    it('proposes nobody until the questionnaire is complete', async () => {
      await dataSource.query(`DELETE FROM bee_answers WHERE user_id = $1`, [ANA]);
      const page = await bee.proposals(actor(ANA), NOW);
      expect(page).toMatchObject({ items: [], reason: 'questionnaire_incomplete' });
      expect(await dataSource.query(`SELECT * FROM bee_proposal_runs`)).toEqual([]);
    });

    it('makes a bee match when both accept, inside the transaction that marks the proposal', async () => {
      const page = await bee.proposals(actor(ANA), NOW);
      const proposal = page.items.find((item) => item.counterpartId === BO)!;

      const first = await bee.respond(actor(ANA), proposal.id, 'accept', NOW);
      expect(first).toMatchObject({
        matched: false,
        proposal: { status: 'open', myDecision: 'accepted' },
      });
      const second = await bee.respond(actor(BO), proposal.id, 'accept', NOW);
      expect(second.matched).toBe(true);
      // The wire shape the clients parse (TASK-105c), as JSON would carry it.
      for (const answer of [first, second]) {
        expect(BeeRespondResultSchema.safeParse(JSON.parse(JSON.stringify(answer))).success).toBe(
          true,
        );
      }
      expect(second.proposal.matchId).not.toBeNull();

      const [match] = (await dataSource.query(`SELECT id, origin FROM matches`)) as {
        id: string;
        origin: string;
      }[];
      expect(match).toEqual({ id: second.proposal.matchId, origin: 'bee' });
      // The same accept again answers the same match.
      const again = await bee.respond(actor(BO), proposal.id, 'accept', NOW);
      expect(again.proposal.matchId).toBe(match?.id);
      expect(await dataSource.query(`SELECT count(*)::int AS n FROM matches`)).toEqual([{ n: 1 }]);
      expect(assertSwipeableCalls).toEqual([BO, ANA, ANA]);
    });

    it('closes for both on a decline, and never refuses the decline', async () => {
      const page = await bee.proposals(actor(ANA), NOW);
      const proposal = page.items.find((item) => item.counterpartId === CY)!;
      // Out of the pilot since, and still free to say no.
      await admin.uninvite(ANA, ADMIN);
      const declined = await bee.respond(actor(ANA), proposal.id, 'decline', NOW);
      expect(declined.proposal.status).toBe('declined');
      await admin.invite([ANA], ADMIN);
      expect(
        (await refusal(async () => bee.respond(actor(CY), proposal.id, 'accept', NOW))).details,
      ).toMatchObject({
        reason: 'closed',
      });
    });

    it('refuses an expired proposal', async () => {
      const page = await bee.proposals(actor(ANA), NOW);
      const later = new Date(NOW.getTime() + 73 * 3_600_000);
      expect(
        (await refusal(async () => bee.respond(actor(ANA), page.items[0]!.id, 'accept', later)))
          .details,
      ).toMatchObject({ reason: 'expired' });
    });

    it('holds the proposal CHECKs for anything that reaches the table', async () => {
      const insert = async (columns: string, values: string) =>
        dataSource.query(
          `INSERT INTO bee_proposals (user_a, user_b, proposed_for, day, ranked_by, expires_at${columns})
           VALUES ($1, $2, $1, '2026-10-03', 'model', now()${values})`,
          [ANA, BO],
        );
      // Both accepted but still open: the status is the two answers.
      await expect(insert(`, decision_a, decision_b`, `, 'accepted', 'accepted'`)).rejects.toThrow(
        /bee_proposals_matched_check/u,
      );
      // Matched with no match to name.
      await expect(
        insert(`, decision_a, decision_b, status`, `, 'accepted', 'accepted', 'matched'`),
      ).rejects.toThrow(/bee_proposals_match_id_check/u);
      // A decline that left the proposal open.
      await expect(insert(`, decision_a`, `, 'declined'`)).rejects.toThrow(
        /bee_proposals_declined_check/u,
      );
      await expect(
        dataSource.query(
          `INSERT INTO bee_proposals (user_a, user_b, proposed_for, day, ranked_by, expires_at)
           VALUES ($2, $1, $1, '2026-10-03', 'model', now())`,
          [ANA, BO],
        ),
      ).rejects.toThrow(/bee_proposals_order_check/u);
      await expect(insert(`, reason`, `, '   '`)).rejects.toThrow(/bee_proposals_reason_check/u);
    });
  });

  describe('the questionnaire CMS', () => {
    it('runs draft → live → retired, freezes a live question’s options, and audits each write', async () => {
      await admin.createQuestion({ ...weekend, key: 'music' }, ADMIN);
      await admin.updateQuestion('music', { ...weekend, kind: 'multi' }, ADMIN);
      await admin.transitionQuestion('music', 'publish', ADMIN, NOW);
      await expect(
        admin.updateQuestion(
          'music',
          { ...weekend, kind: 'multi', options: [weekend.options[0]!] },
          ADMIN,
        ),
      ).rejects.toThrow(/keeps every option/u);
      await expect(admin.deleteQuestion('music', ADMIN)).rejects.toThrow(/Only a draft/u);
      await admin.transitionQuestion('music', 'retire', ADMIN, NOW);
      await expect(admin.transitionQuestion('music', 'publish', ADMIN, NOW)).rejects.toThrow(
        /cannot/u,
      );

      const audited = (await dataSource.query(
        `SELECT action FROM admin_audit WHERE entity_type = 'bee_question' AND entity_id = 'music'
          ORDER BY at, action`,
      )) as { action: string }[];
      expect(audited.map((row) => row.action)).toEqual([
        'dating.bee_question.create',
        'dating.bee_question.update',
        'dating.bee_question.transition',
        'dating.bee_question.transition',
      ]);
    });

    it('refuses an answer to a draft or retired question, or one that does not fit', async () => {
      await admin.createQuestion({ ...weekend, key: 'draft_only' }, ADMIN);
      const refused = await refusal(async () =>
        bee.saveAnswers(actor(ANA), {
          answers: [
            { questionKey: 'draft_only', value: ['outdoors'] },
            { questionKey: weekend.key, value: ['beach'] },
          ],
        }),
      );
      expect(refused.reason).toBe('invalid');
      expect((refused.details as { fieldErrors: unknown[] }).fieldErrors).toHaveLength(2);
    });
  });

  describe('the cohort manager', () => {
    it('keeps both of two invites sent at the same moment (the flag’s row lock)', async () => {
      const [x, y] = [id(70), id(71)];
      await Promise.all([admin.invite([x], ADMIN), admin.invite([y], ADMIN)]);
      expect((await admin.cohort()).members.map((member) => member.userId)).toEqual(
        expect.arrayContaining([x, y, ...INVITED]),
      );
    });

    it('refuses an invite list past 500', async () => {
      const many = Array.from({ length: 100 }, (_, index) => id(1_000 + index));
      for (let batch = 0; batch < 4; batch += 1) {
        // oxlint-disable-next-line no-await-in-loop -- filling the list
        await admin.invite(
          Array.from({ length: 100 }, (_, index) => id(2_000 + batch * 100 + index)),
          ADMIN,
        );
      }
      await expect(admin.invite(many, ADMIN)).rejects.toThrow(/at most 500/u);
    });
  });

  describe('data rights', () => {
    it('erases answers, both sides of every proposal and the invite', async () => {
      await bee.proposals(actor(ANA), NOW);
      const registry = new DataRightsRegistry();
      new BeeDataRightsContributor(registry, store).onModuleInit();
      new FlagCohortsDataRightsContributor(registry, flags).onModuleInit();

      const sections = new Map(
        (await registry.exportAll(BO)).map((section) => [
          section.name,
          section.data as { proposals?: unknown[]; cohorts?: string[] },
        ]),
      );
      expect(sections.get('bee')?.proposals).toHaveLength(1);
      expect(sections.get('flag_cohorts')?.cohorts).toEqual(['bee_pilot']);

      const results = await registry.eraseAll(BO);
      expect(results.every((result) => result.ok)).toBe(true);
      expect(await dataSource.query(`SELECT * FROM bee_answers WHERE user_id = $1`, [BO])).toEqual(
        [],
      );
      expect(
        await dataSource.query(`SELECT * FROM bee_proposals WHERE user_a = $1 OR user_b = $1`, [
          BO,
        ]),
      ).toEqual([]);
      expect((await admin.cohort()).members.map((member) => member.userId)).not.toContain(BO);
      // Everybody else's rows stay.
      expect(await dataSource.query(`SELECT count(*)::int AS n FROM bee_proposals`)).not.toEqual([
        { n: 0 },
      ]);
    });
  });

  describe('migration', () => {
    it('widens the match origins and gives them back', async () => {
      const runner = dataSource.createQueryRunner();
      const { BeePilot1789010600000 } =
        await import('../../src/migrations/1789010600000-BeePilot.js');
      try {
        await new BeePilot1789010600000().down(runner);
        expect(await dataSource.query(`SELECT to_regclass('bee_proposals') AS t`)).toEqual([
          { t: null },
        ]);
        await new BeePilot1789010600000().up(runner);
        expect(await dataSource.query(`SELECT to_regclass('bee_proposals')::text AS t`)).toEqual([
          { t: 'bee_proposals' },
        ]);
      } finally {
        await runner.release();
      }
    });
  });
});
