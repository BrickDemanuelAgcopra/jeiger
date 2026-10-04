/**
 * Which arm of an experiment one person is in — the whole of the assignment
 * rule, as a pure function (TASK-105a · `FLAG-1`; ADR-160).
 *
 * Separate from the service for the reason `flag-evaluator.ts` is: the rule
 * is what has to be right, and it is a statement about gates and a hash, not
 * about Redis or PostgreSQL.
 *
 * The gates, in order — the first that fails is the answer's `excludedBy`:
 *
 * | gate          | in when                                                          |
 * |---------------|------------------------------------------------------------------|
 * | `not_running` | the experiment is `running` (paused and concluded show control)  |
 * | `anonymous`   | there is a user id to hash (no identity is no membership)        |
 * | `flag`        | the surface's flag is on for the caller — the cohort gate        |
 * | `audience`    | the experiment's own targeting matches (the flags' rules)        |
 * | `cohort`      | `audience.cohort` is absent or lists the caller                  |
 * | `traffic`     | `bucket(userId, 'experiment:<key>:traffic') < trafficPct`        |
 *
 * Then the arm is `bucket(userId, 'experiment:<key>')` over the weights. Two
 * salts, so whether a person is *in* and *which arm* are independent: raising
 * the traffic share admits new people without moving anybody already in.
 */

import {
  assignExperimentVariant,
  type ExperimentAudience,
  type ExperimentExclusion,
  type ExperimentState,
  type ExperimentVariant,
  type FlagContext,
} from '@jeiger/contracts';

import { ROLLOUT_BUCKETS, rolloutBucket } from '../../../common/rollout-bucket.js';
import { matchesTargeting } from '../flag-evaluator.js';

/** What the rule reads of an experiment. */
export interface AssignableExperiment {
  readonly key: string;
  readonly state: ExperimentState;
  readonly variants: readonly ExperimentVariant[];
  readonly audience: ExperimentAudience;
  readonly trafficPct: number;
}

export type ExperimentAssignment =
  | { readonly variant: string; readonly excludedBy: null }
  | { readonly variant: null; readonly excludedBy: ExperimentExclusion };

/** The hash salts — exported so a test can pin that they differ. */
export const trafficSalt = (key: string): string => `experiment:${key}:traffic`;
export const variantSalt = (key: string): string => `experiment:${key}`;

/**
 * Assign one person.
 *
 * `flagOn` is the surface flag already resolved for this caller — asked by the
 * service through `FlagsService.isOn`, so a `beta` invite list, a country rule
 * or a rollout on the flag all gate the experiment exactly as they gate the
 * feature.
 */
export function assignExperiment(
  experiment: AssignableExperiment,
  flagOn: boolean,
  context: FlagContext,
): ExperimentAssignment {
  if (experiment.state !== 'running') return excluded('not_running');
  const { userId } = context;
  if (userId === undefined) return excluded('anonymous');
  if (!flagOn) return excluded('flag');
  if (!matchesTargeting(experiment.audience, context)) return excluded('audience');
  const { cohort } = experiment.audience;
  if (cohort !== undefined && !cohort.includes(userId)) return excluded('cohort');
  if (!inTraffic(userId, experiment.key, experiment.trafficPct)) return excluded('traffic');

  return {
    variant: assignExperimentVariant(
      rolloutBucket(userId, variantSalt(experiment.key)),
      experiment.variants,
    ),
    excludedBy: null,
  };
}

/** `0` lets nobody in and `100` everybody, exactly — as a flag rollout. */
function inTraffic(userId: string, key: string, trafficPct: number): boolean {
  if (trafficPct <= 0) return false;
  if (trafficPct >= 100) return true;
  return rolloutBucket(userId, trafficSalt(key)) < trafficPct * (ROLLOUT_BUCKETS / 100);
}

function excluded(excludedBy: ExperimentExclusion): ExperimentAssignment {
  return { variant: null, excludedBy };
}
