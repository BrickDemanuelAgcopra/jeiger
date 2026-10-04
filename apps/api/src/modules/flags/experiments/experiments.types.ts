/**
 * The experiments boundary: what other modules see, and what it throws
 * (TASK-105a · `FLAG-1`).
 *
 * `ExperimentsReader` is the whole surface another module gets — the arm a
 * person is in, and "record that they were shown it". Never the audience,
 * the weights or the results: a module that could read the rule would end up
 * branching on it, which is the flags' reason too (`flags.types.ts`).
 * TASK-105b's Bee reads `bee_pilot` through it.
 */

import type { ExperimentSurface, FlagContext } from '@jeiger/contracts';

export interface ExperimentsReader {
  /** The caller's arm on every surface, `null` where they are in none. Logs nothing. */
  assignments(context: FlagContext): Promise<Record<ExperimentSurface, string | null>>;

  /** The caller's arm on one surface, or `null`. Logs nothing. */
  assignmentFor(surface: ExperimentSurface, context: FlagContext): Promise<string | null>;

  /**
   * Record that the caller was shown their arm, and answer it. `null` — the
   * status quo — when they are in no arm, and also when the exposure could
   * not be recorded: an arm shown but not counted would bias the results.
   */
  expose(surface: ExperimentSurface, context: FlagContext): Promise<string | null>;
}

export const EXPERIMENT_REJECTIONS = [
  'not_found',
  'conflict',
  'surface_busy',
  'frozen',
  'concluded',
  'invalid_transition',
  'invalid',
] as const;
export type ExperimentRejection = (typeof EXPERIMENT_REJECTIONS)[number];

/** An admin write the experiment's state or definition does not allow. */
export class ExperimentRejectedError extends Error {
  constructor(
    readonly reason: ExperimentRejection,
    message: string,
  ) {
    super(message);
    this.name = 'ExperimentRejectedError';
  }
}
