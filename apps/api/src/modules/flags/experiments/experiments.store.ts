/**
 * Every read and write of `experiments` and `experiment_exposures`
 * (TASK-105a · `FLAG-1`). Nothing outside `experiments/` calls it.
 *
 * Parameterised SQL rather than entities: the rows are small, jsonb-heavy and
 * read whole, and the two writes that matter — the exposure upsert and the
 * conversion mark — are single statements whose guards *are* the rules
 * (first arm recorded wins; a conversion counts once and only after the first
 * exposure). Every `UPDATE … RETURNING` goes through a CTE, because
 * `manager.query` hands back `[rows, affected]` for a bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  LIVE_EXPERIMENT_STATES,
  type ExperimentAudience,
  type ExperimentGoal,
  type ExperimentState,
  type ExperimentVariant,
} from '@jeiger/contracts';

/** One `experiments` row, camel-cased. */
export interface ExperimentRow {
  readonly key: string;
  readonly surface: string;
  readonly flagKey: string | null;
  readonly name: string;
  readonly description: string | null;
  readonly state: ExperimentState;
  readonly variants: readonly ExperimentVariant[];
  readonly audience: ExperimentAudience;
  readonly trafficPct: number;
  readonly goal: ExperimentGoal | null;
  readonly winner: string | null;
  readonly startedAt: Date | null;
  readonly endedAt: Date | null;
  readonly createdBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewExperiment {
  readonly key: string;
  readonly surface: string;
  readonly flagKey: string;
  readonly name: string;
  readonly description: string | null;
  readonly variants: readonly ExperimentVariant[];
  readonly audience: ExperimentAudience;
  readonly trafficPct: number;
  readonly goal: ExperimentGoal | null;
  readonly createdBy: string | null;
}

export interface ExperimentFields {
  readonly name: string;
  readonly description: string | null;
  readonly variants: readonly ExperimentVariant[];
  readonly audience: ExperimentAudience;
  readonly trafficPct: number;
  readonly goal: ExperimentGoal | null;
}

export interface ExposureRow {
  readonly experimentKey: string;
  readonly variant: string;
  readonly firstExposedAt: Date;
  readonly lastExposedAt: Date;
  readonly convertedAt: Date | null;
}

export interface VariantCount {
  readonly variant: string;
  readonly exposed: number;
  readonly converted: number;
}

const COLUMNS = `key, surface, flag_key, name, description, state, variants_json, audience_json,
  traffic_pct, goal, winner, started_at, ended_at, created_by, created_at, updated_at`;

const LIVE = LIVE_EXPERIMENT_STATES.map((state) => `'${state}'`).join(', ');

interface RawExperiment {
  key: string;
  surface: string;
  flag_key: string | null;
  name: string;
  description: string | null;
  state: ExperimentState;
  variants_json: ExperimentVariant[];
  audience_json: ExperimentAudience;
  traffic_pct: number | string;
  goal: ExperimentGoal | null;
  winner: string | null;
  started_at: Date | null;
  ended_at: Date | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

interface RawExposure {
  experiment_key: string;
  variant: string;
  first_exposed_at: Date;
  last_exposed_at: Date;
  converted_at: Date | null;
}

@Injectable()
export class ExperimentsStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  async list(): Promise<ExperimentRow[]> {
    const rows = (await this.manager().query(
      `SELECT ${COLUMNS} FROM experiments ORDER BY created_at DESC, key`,
    )) as RawExperiment[];
    return rows.map(toRow);
  }

  /** The experiments that can assign anybody: `running` only. */
  async running(): Promise<ExperimentRow[]> {
    const rows = (await this.manager().query(
      `SELECT ${COLUMNS} FROM experiments WHERE state = 'running'`,
    )) as RawExperiment[];
    return rows.map(toRow);
  }

  async get(key: string, manager?: EntityManager, lock = false): Promise<ExperimentRow | null> {
    const rows = (await this.manager(manager).query(
      `SELECT ${COLUMNS} FROM experiments WHERE key = $1${lock ? ' FOR UPDATE' : ''}`,
      [key],
    )) as RawExperiment[];
    return rows[0] === undefined ? null : toRow(rows[0]);
  }

  async insert(manager: EntityManager, input: NewExperiment): Promise<ExperimentRow> {
    const rows = (await manager.query(
      `INSERT INTO experiments (key, surface, flag_key, name, description, state, variants_json,
         audience_json, traffic_pct, goal, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, 'draft', $6::jsonb, $7::jsonb, $8, $9, $10, $10)
       RETURNING ${COLUMNS}`,
      [
        input.key,
        input.surface,
        input.flagKey,
        input.name,
        input.description,
        JSON.stringify(input.variants),
        JSON.stringify(input.audience),
        input.trafficPct,
        input.goal,
        input.createdBy,
      ],
    )) as RawExperiment[];
    return toRow(rows[0]!);
  }

  async updateFields(
    manager: EntityManager,
    key: string,
    fields: ExperimentFields,
    actorId: string | null,
  ): Promise<ExperimentRow> {
    const rows = (await manager.query(
      `WITH updated AS (
         UPDATE experiments
            SET name = $2, description = $3, variants_json = $4::jsonb, audience_json = $5::jsonb,
                traffic_pct = $6, goal = $7, updated_by = $8, updated_at = now()
          WHERE key = $1
          RETURNING ${COLUMNS})
       SELECT * FROM updated`,
      [
        key,
        fields.name,
        fields.description,
        JSON.stringify(fields.variants),
        JSON.stringify(fields.audience),
        fields.trafficPct,
        fields.goal,
        actorId,
      ],
    )) as RawExperiment[];
    return toRow(rows[0]!);
  }

  /**
   * Move to `state`. `started_at` is set the first time it leaves `draft`,
   * `ended_at` when it concludes — database time, so the CHECKs and the
   * exposures it is compared with share one clock.
   */
  async moveTo(
    manager: EntityManager,
    key: string,
    state: ExperimentState,
    winner: string | null,
    actorId: string | null,
  ): Promise<ExperimentRow> {
    const rows = (await manager.query(
      `WITH updated AS (
         UPDATE experiments
            SET state = $2,
                winner = $3,
                started_at = COALESCE(started_at, CASE WHEN $2 <> 'draft' THEN now() END),
                ended_at = CASE WHEN $2 = 'concluded' THEN now() END,
                updated_by = $4,
                updated_at = now()
          WHERE key = $1
          RETURNING ${COLUMNS})
       SELECT * FROM updated`,
      [key, state, winner, actorId],
    )) as RawExperiment[];
    return toRow(rows[0]!);
  }

  async remove(manager: EntityManager, key: string): Promise<void> {
    await manager.query(`DELETE FROM experiments WHERE key = $1`, [key]);
  }

  /** Is another experiment live on this surface? The partial unique index is the guarantee; this is the message. */
  async liveOn(manager: EntityManager, surface: string, except: string): Promise<string | null> {
    const rows = (await manager.query(
      `SELECT key FROM experiments WHERE surface = $1 AND key <> $2 AND state IN (${LIVE}) LIMIT 1`,
      [surface, except],
    )) as { key: string }[];
    return rows[0]?.key ?? null;
  }

  /**
   * Record an exposure. The first arm recorded is kept (`variant` is not in
   * the `DO UPDATE`), so the read model can never show one person in two arms
   * of one experiment. Returns the arm stored.
   */
  async expose(experimentKey: string, userId: string, variant: string): Promise<string> {
    const rows = (await this.manager().query(
      `INSERT INTO experiment_exposures (experiment_key, user_id, variant)
       VALUES ($1, $2, $3)
       ON CONFLICT (experiment_key, user_id)
       DO UPDATE SET last_exposed_at = GREATEST(experiment_exposures.last_exposed_at, now())
       RETURNING variant`,
      [experimentKey, userId, variant],
    )) as { variant: string }[];
    return rows[0]!.variant;
  }

  /**
   * Mark a conversion for each listed person exposed to a live experiment
   * counting `goal`, once, and only when the event happened at or after their
   * first exposure. Idempotent: a redelivered event finds `converted_at` set.
   */
  async markConversions(
    goal: ExperimentGoal,
    userIds: readonly string[],
    occurredAt: Date,
  ): Promise<number> {
    if (userIds.length === 0) return 0;
    const rows = (await this.manager().query(
      `WITH marked AS (
         UPDATE experiment_exposures e
            SET converted_at = $3
           FROM experiments x
          WHERE x.key = e.experiment_key
            AND x.goal = $1
            AND x.state IN (${LIVE})
            AND e.user_id = ANY($2::uuid[])
            AND e.converted_at IS NULL
            AND e.first_exposed_at <= $3
          RETURNING e.user_id)
       SELECT count(*)::int AS count FROM marked`,
      [goal, [...userIds], occurredAt],
    )) as { count: number }[];
    return rows[0]?.count ?? 0;
  }

  async countsFor(experimentKey: string): Promise<VariantCount[]> {
    const rows = (await this.manager().query(
      `SELECT variant, count(*)::int AS exposed, count(converted_at)::int AS converted
         FROM experiment_exposures
        WHERE experiment_key = $1
        GROUP BY variant`,
      [experimentKey],
    )) as VariantCount[];
    return rows;
  }

  async exposureOf(experimentKey: string, userId: string): Promise<ExposureRow | null> {
    const rows = (await this.manager().query(
      `SELECT experiment_key, variant, first_exposed_at, last_exposed_at, converted_at
         FROM experiment_exposures WHERE experiment_key = $1 AND user_id = $2`,
      [experimentKey, userId],
    )) as RawExposure[];
    return rows[0] === undefined ? null : toExposure(rows[0]);
  }

  async exposuresOf(userId: string): Promise<ExposureRow[]> {
    const rows = (await this.manager().query(
      `SELECT experiment_key, variant, first_exposed_at, last_exposed_at, converted_at
         FROM experiment_exposures WHERE user_id = $1 ORDER BY first_exposed_at`,
      [userId],
    )) as RawExposure[];
    return rows.map(toExposure);
  }

  async eraseExposures(userId: string): Promise<number> {
    const rows = (await this.manager().query(
      `WITH removed AS (DELETE FROM experiment_exposures WHERE user_id = $1 RETURNING 1)
       SELECT count(*)::int AS count FROM removed`,
      [userId],
    )) as { count: number }[];
    return rows[0]?.count ?? 0;
  }
}

function toRow(raw: RawExperiment): ExperimentRow {
  return {
    key: raw.key,
    surface: raw.surface,
    flagKey: raw.flag_key,
    name: raw.name,
    description: raw.description,
    state: raw.state,
    variants: raw.variants_json,
    audience: raw.audience_json,
    trafficPct: Number(raw.traffic_pct),
    goal: raw.goal,
    winner: raw.winner,
    startedAt: raw.started_at,
    endedAt: raw.ended_at,
    createdBy: raw.created_by,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

function toExposure(raw: RawExposure): ExposureRow {
  return {
    experimentKey: raw.experiment_key,
    variant: raw.variant,
    firstExposedAt: raw.first_exposed_at,
    lastExposedAt: raw.last_exposed_at,
    convertedAt: raw.converted_at,
  };
}
