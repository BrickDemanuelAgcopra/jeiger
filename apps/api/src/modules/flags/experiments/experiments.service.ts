/**
 * `ExperimentsService` — A/B tests and cohorts on the flags (TASK-105a ·
 * `FLAG-1`; feature map §37 row 3; ADR-160).
 *
 * **Reading an arm.** The running experiments are cached in Redis as one
 * entry (the table is a handful of rows; every write deletes the entry); for
 * each surface with a running experiment, the surface's flag is asked through
 * `FlagsService.isOn` — that is the cohort gate — and the pure
 * `assignExperiment` decides the rest. Every failure answers `null`, the
 * status quo, never an arm: an experiment exists to keep a change away from
 * most people, so the safe direction for an error is the control.
 *
 * **Recording an exposure.** The server recomputes the arm — a client never
 * says which arm it saw — and upserts one row per person per experiment. A
 * Redis `SET NX` guard lets through one write per person per experiment per
 * hour, so a page render is not a database write; the row's
 * `last_exposed_at` is therefore accurate to the hour (q1079). If the write
 * fails the caller is told `null` and shows the control: an arm shown and not
 * counted would bias the results.
 *
 * **Admin writes** follow `FlagsService.set`: lock the row, check, write,
 * `admin_audit` in the same transaction, then drop the cache entry.
 */

import {
  EXPERIMENT_SURFACES,
  experimentControl,
  experimentSurfaceDefinition,
  experimentTransition,
  experimentUpdateIssues,
  ExperimentAudienceSchema,
  ExperimentVariantSchema,
  type Experiment,
  type ExperimentAssignmentExplanation,
  type ExperimentAssignmentQuery,
  type ExperimentGoal,
  type ExperimentInput,
  type ExperimentResults,
  type ExperimentSurface,
  type ExperimentTransitionInput,
  type ExperimentUpdate,
  type FlagContext,
  type FlagKey,
} from '@jeiger/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { AuditService } from '../../config/audit.service.js';
import { FlagsService } from '../flags.service.js';
import {
  assignExperiment,
  type AssignableExperiment,
  type ExperimentAssignment,
} from './experiment-evaluator.js';
import { ExperimentsStore, type ExperimentRow } from './experiments.store.js';
import { ExperimentRejectedError, type ExperimentsReader } from './experiments.types.js';

/** Redis entry holding the running experiments. */
export const RUNNING_EXPERIMENTS_CACHE_KEY = 'experiments:v1:running';
export const RUNNING_EXPERIMENTS_TTL_SECONDS = 60;
/** One exposure write per person per experiment per this many seconds. */
export const EXPOSURE_GUARD_SECONDS = 3_600;

export const EXPERIMENT_AUDIT_ENTITY_TYPE = 'experiment';
export const EXPERIMENT_AUDIT_ACTIONS = {
  create: 'experiment.create',
  update: 'experiment.update',
  transition: 'experiment.transition',
  delete: 'experiment.delete',
} as const;

export const exposureGuardKey = (experimentKey: string, userId: string): string =>
  `experiments:v1:seen:${experimentKey}:${userId}`;

/** What the cache holds per running experiment — re-validated on read. */
const CachedExperimentSchema = z.object({
  key: z.string(),
  surface: z.string(),
  variants: z.array(ExperimentVariantSchema),
  audience: ExperimentAudienceSchema,
  trafficPct: z.int().min(0).max(100),
});
type CachedExperiment = z.infer<typeof CachedExperimentSchema>;

const ONE_LIVE_CONSTRAINT = 'experiments_one_live';
const PRIMARY_KEY_CONSTRAINT = 'experiments_pkey';

@Injectable()
export class ExperimentsService implements ExperimentsReader {
  private readonly logger = new Logger(ExperimentsService.name);

  constructor(
    private readonly store: ExperimentsStore,
    private readonly flags: FlagsService,
    private readonly audit: AuditService,
    @InjectRedis('cache') private readonly cache: RedisKeyValue,
  ) {}

  /* ------------------------------------------------------------- consumer */

  async assignments(context: FlagContext): Promise<Record<ExperimentSurface, string | null>> {
    const running = await this.runningBySurface();
    const entries = await Promise.all(
      EXPERIMENT_SURFACES.map(async (definition) => {
        const experiment = running.get(definition.key);
        if (experiment === undefined) return [definition.key, null] as const;
        const assignment = await this.assign(experiment, context);
        return [definition.key, assignment.variant] as const;
      }),
    );
    return Object.fromEntries(entries) as Record<ExperimentSurface, string | null>;
  }

  async assignmentFor(surface: ExperimentSurface, context: FlagContext): Promise<string | null> {
    const experiment = (await this.runningBySurface()).get(surface);
    if (experiment === undefined) return null;
    return (await this.assign(experiment, context)).variant;
  }

  async expose(surface: ExperimentSurface, context: FlagContext): Promise<string | null> {
    const experiment = (await this.runningBySurface()).get(surface);
    if (experiment === undefined || context.userId === undefined) return null;
    const { variant } = await this.assign(experiment, context);
    if (variant === null) return null;

    const guard = exposureGuardKey(experiment.key, context.userId);
    try {
      const fresh = await this.cache.set(guard, '1', 'EX', EXPOSURE_GUARD_SECONDS, 'NX');
      // Recorded within the hour: the stored arm is the computed one (the
      // weights are frozen and the first arm recorded is kept).
      if (fresh === null) return variant;
    } catch (error) {
      // No guard, so write anyway: the guard saves load, it decides nothing.
      this.logger.warn(`exposure guard unavailable: ${message(error)}`);
    }

    try {
      return await this.store.expose(experiment.key, context.userId, variant);
    } catch (error) {
      this.logger.error(`failed to record an exposure to ${experiment.key}: ${message(error)}`);
      await this.cache.del(guard).catch(() => 0);
      return null;
    }
  }

  /** `match.created` / `event.sent` → conversions; the consumer's one call. */
  async recordConversions(
    goal: ExperimentGoal,
    userIds: readonly string[],
    occurredAt: Date,
  ): Promise<number> {
    return this.store.markConversions(goal, userIds, occurredAt);
  }

  /* --------------------------------------------------------------- admin */

  async list(): Promise<Experiment[]> {
    return (await this.store.list()).map(toExperiment);
  }

  async get(key: string): Promise<Experiment> {
    return toExperiment(await this.found(key));
  }

  async create(input: ExperimentInput, actorId: string | null): Promise<Experiment> {
    const definition = experimentSurfaceDefinition(input.surface)!;
    try {
      const row = await this.store.transaction(async (manager) => {
        const created = await this.store.insert(manager, {
          key: input.key,
          surface: input.surface,
          flagKey: definition.flag,
          name: input.name,
          description: input.description,
          variants: input.variants,
          audience: input.audience,
          trafficPct: input.trafficPct,
          goal: input.goal,
          createdBy: actorId,
        });
        await this.audit.record(
          {
            actorId,
            action: EXPERIMENT_AUDIT_ACTIONS.create,
            entityType: EXPERIMENT_AUDIT_ENTITY_TYPE,
            entityId: input.key,
            before: null,
            after: toExperiment(created),
          },
          manager,
        );
        return created;
      });
      return toExperiment(row);
    } catch (error) {
      if (isUniqueViolation(error, PRIMARY_KEY_CONSTRAINT)) {
        throw new ExperimentRejectedError('conflict', `An experiment “${input.key}” exists.`);
      }
      throw error;
    }
  }

  async update(key: string, update: ExperimentUpdate, actorId: string | null): Promise<Experiment> {
    const row = await this.store.transaction(async (manager) => {
      const before = await this.store.get(key, manager, true);
      if (before === null) throw notFound(key);
      if (before.state === 'concluded') {
        throw new ExperimentRejectedError('concluded', 'A concluded experiment is a record.');
      }
      if (
        before.state !== 'draft' &&
        (!sameVariants(before.variants, update.variants) || before.goal !== update.goal)
      ) {
        throw new ExperimentRejectedError(
          'frozen',
          'The arms and the goal are fixed once an experiment starts: changing them would move ' +
            'people between arms or count two experiments as one.',
        );
      }
      const issues = experimentUpdateIssues(before.surface as ExperimentSurface, update);
      if (issues.length > 0) throw new ExperimentRejectedError('invalid', issues.join(' '));

      const after = await this.store.updateFields(manager, key, update, actorId);
      await this.audit.record(
        {
          actorId,
          action: EXPERIMENT_AUDIT_ACTIONS.update,
          entityType: EXPERIMENT_AUDIT_ENTITY_TYPE,
          entityId: key,
          before: toExperiment(before),
          after: toExperiment(after),
        },
        manager,
      );
      return after;
    });
    await this.invalidate();
    return toExperiment(row);
  }

  async transition(
    key: string,
    input: ExperimentTransitionInput,
    actorId: string | null,
  ): Promise<Experiment> {
    try {
      const row = await this.store.transaction(async (manager) => {
        const before = await this.store.get(key, manager, true);
        if (before === null) throw notFound(key);
        const to = experimentTransition(before.state, input.action);
        if (to === undefined) {
          throw new ExperimentRejectedError(
            'invalid_transition',
            `A ${before.state} experiment cannot ${input.action}.`,
          );
        }
        const winner = input.winner ?? null;
        if (winner !== null && !before.variants.some((variant) => variant.key === winner)) {
          throw new ExperimentRejectedError('invalid', `“${winner}” is not one of its arms.`);
        }
        if (to === 'running') {
          const live = await this.store.liveOn(manager, before.surface, key);
          if (live !== null) throw surfaceBusy(before.surface, live);
        }

        const after = await this.store.moveTo(manager, key, to, winner, actorId);
        await this.audit.record(
          {
            actorId,
            action: EXPERIMENT_AUDIT_ACTIONS.transition,
            entityType: EXPERIMENT_AUDIT_ENTITY_TYPE,
            entityId: key,
            before: { state: before.state },
            after: { state: after.state, action: input.action, winner },
          },
          manager,
        );
        return after;
      });
      await this.invalidate();
      return toExperiment(row);
    } catch (error) {
      // Two administrators starting two experiments on one surface at once:
      // the index decides, and the loser is told the same thing.
      if (isUniqueViolation(error, ONE_LIVE_CONSTRAINT)) throw surfaceBusy('that surface', null);
      throw error;
    }
  }

  /** A draft only — anything that has run has exposures that are a record. */
  async remove(key: string, actorId: string | null): Promise<void> {
    await this.store.transaction(async (manager) => {
      const before = await this.store.get(key, manager, true);
      if (before === null) throw notFound(key);
      if (before.state !== 'draft') {
        throw new ExperimentRejectedError(
          'invalid_transition',
          'Only a draft can be deleted; conclude an experiment that has run.',
        );
      }
      await this.store.remove(manager, key);
      await this.audit.record(
        {
          actorId,
          action: EXPERIMENT_AUDIT_ACTIONS.delete,
          entityType: EXPERIMENT_AUDIT_ENTITY_TYPE,
          entityId: key,
          before: toExperiment(before),
          after: null,
        },
        manager,
      );
    });
  }

  async results(key: string): Promise<ExperimentResults> {
    const row = await this.found(key);
    const counts = new Map(
      (await this.store.countsFor(key)).map((count) => [count.variant, count]),
    );
    return {
      key: row.key,
      surface: row.surface as ExperimentSurface,
      state: row.state,
      goal: row.goal,
      control: experimentControl(row.surface as ExperimentSurface),
      startedAt: row.startedAt?.toISOString() ?? null,
      endedAt: row.endedAt?.toISOString() ?? null,
      variants: row.variants.map((variant) => {
        const count = counts.get(variant.key);
        const exposed = count?.exposed ?? 0;
        const converted = count?.converted ?? 0;
        return {
          variant: variant.key,
          weightBps: variant.weightBps,
          exposed,
          converted,
          conversionRate: exposed === 0 ? null : converted / exposed,
        };
      }),
    };
  }

  /** Would this person be in, and where? The administrator states the place and platform. */
  async explain(
    key: string,
    query: ExperimentAssignmentQuery,
  ): Promise<ExperimentAssignmentExplanation> {
    const row = await this.found(key);
    const context: FlagContext = {
      userId: query.userId,
      ...(query.country === undefined ? {} : { country: query.country }),
      ...(query.city === undefined ? {} : { city: query.city }),
      ...(query.platform === undefined ? {} : { platform: query.platform }),
    };
    const assignment = await this.assign(row, context, row.state);
    const exposure = await this.store.exposureOf(key, query.userId);
    return {
      key,
      userId: query.userId,
      variant: assignment.variant,
      excludedBy: assignment.excludedBy,
      exposure:
        exposure === null
          ? null
          : {
              variant: exposure.variant,
              firstExposedAt: exposure.firstExposedAt.toISOString(),
              lastExposedAt: exposure.lastExposedAt.toISOString(),
              convertedAt: exposure.convertedAt?.toISOString() ?? null,
            },
    };
  }

  /* ------------------------------------------------------------- private */

  private async found(key: string): Promise<ExperimentRow> {
    const row = await this.store.get(key);
    if (row === null) throw notFound(key);
    return row;
  }

  private async assign(
    experiment: Omit<AssignableExperiment, 'state'> & { readonly surface: string },
    context: FlagContext,
    state: ExperimentRow['state'] = 'running',
  ): Promise<ExperimentAssignment> {
    const definition = experimentSurfaceDefinition(experiment.surface);
    if (definition === undefined) return { variant: null, excludedBy: 'not_running' };
    let flagOn = false;
    try {
      flagOn = await this.flags.isOn(definition.flag as FlagKey, context);
    } catch {
      // Every flag failure resolves off.
    }
    return assignExperiment({ ...experiment, state }, flagOn, context);
  }

  /** Running experiments by surface, through the cache; `{}` on any failure. */
  private async runningBySurface(): Promise<Map<string, CachedExperiment>> {
    try {
      let cached: CachedExperiment[] | undefined;
      try {
        const raw = await this.cache.get(RUNNING_EXPERIMENTS_CACHE_KEY);
        if (raw !== null) {
          const parsed = z.array(CachedExperimentSchema).safeParse(JSON.parse(raw));
          if (parsed.success) cached = parsed.data;
        }
      } catch (error) {
        this.logger.warn(`experiment cache read failed: ${message(error)}`);
      }
      if (cached === undefined) {
        cached = (await this.store.running()).map((row) => ({
          key: row.key,
          surface: row.surface,
          variants: [...row.variants],
          audience: row.audience,
          trafficPct: row.trafficPct,
        }));
        await this.cache
          .set(
            RUNNING_EXPERIMENTS_CACHE_KEY,
            JSON.stringify(cached),
            'EX',
            RUNNING_EXPERIMENTS_TTL_SECONDS,
          )
          .catch((error: unknown) => {
            this.logger.warn(`experiment cache write failed: ${message(error)}`);
          });
      }
      return new Map(cached.map((experiment) => [experiment.surface, experiment]));
    } catch (error) {
      this.logger.error(
        `running experiments unavailable; everyone sees control: ${message(error)}`,
      );
      return new Map();
    }
  }

  private async invalidate(): Promise<void> {
    try {
      await this.cache.del(RUNNING_EXPERIMENTS_CACHE_KEY);
    } catch (error) {
      this.logger.error(
        `experiment cache invalidation failed; it expires within ` +
          `${RUNNING_EXPERIMENTS_TTL_SECONDS}s: ${message(error)}`,
      );
    }
  }
}

export function toExperiment(row: ExperimentRow): Experiment {
  const surface = row.surface as ExperimentSurface;
  return {
    key: row.key,
    surface,
    flag: row.flagKey ?? experimentSurfaceDefinition(surface)?.flag ?? '',
    name: row.name,
    description: row.description,
    state: row.state,
    variants: [...row.variants],
    control: experimentControl(surface),
    audience: row.audience,
    trafficPct: row.trafficPct,
    goal: row.goal,
    winner: row.winner,
    startedAt: row.startedAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function sameVariants(
  a: readonly { key: string; weightBps: number }[],
  b: readonly { key: string; weightBps: number }[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (variant, index) =>
        variant.key === b[index]?.key && variant.weightBps === b[index]?.weightBps,
    )
  );
}

function notFound(key: string): ExperimentRejectedError {
  return new ExperimentRejectedError('not_found', `No experiment “${key}”.`);
}

function surfaceBusy(surface: string, live: string | null): ExperimentRejectedError {
  return new ExperimentRejectedError(
    'surface_busy',
    `${live === null ? 'Another experiment' : `“${live}”`} is already running or paused on ${surface}; ` +
      'conclude it first — a person reads one arm per surface.',
  );
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  const driver = (error as { driverError?: { code?: unknown; constraint?: unknown } }).driverError;
  const code = (error as { code?: unknown }).code ?? driver?.code;
  const named = (error as { constraint?: unknown }).constraint ?? driver?.constraint;
  return code === '23505' && named === constraint;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
