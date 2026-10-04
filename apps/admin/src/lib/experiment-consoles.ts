/**
 * System ▸ Experiments — the manager's pure vocabulary (TASK-105d · `FLAG-1`;
 * feature map §37 row 3, §40; ADR-160).
 *
 * Every control the manager draws is derived from the contracts' own tables,
 * so a button is drawn only where `ExperimentsService` would accept it:
 * the transitions from `experimentTransition` (the service asks the same
 * function under its row lock), the editable fields from the rule
 * `ExperimentUpdateSchema` states (arms and goal a draft's only; nothing once
 * concluded). `test/unit/experiment-consoles.test.ts` sweeps both against the
 * catalogues in both directions.
 *
 * Pure: no `server-only`, so the test and the Client Components import it.
 */

import {
  EXPERIMENT_ACTIONS,
  EXPERIMENT_SURFACES,
  LIVE_EXPERIMENT_STATES,
  ExperimentAssignmentQuerySchema,
  experimentTransition,
  type Experiment,
  type ExperimentAssignmentQuery,
  type ExperimentAction,
  type ExperimentExclusion,
  type ExperimentState,
  type ExperimentSurface,
  type ExperimentVariant,
} from '@jeiger/contracts';

export const EXPERIMENTS_PATH = '/system/experiments';

export function experimentPath(key: string): string {
  return `${EXPERIMENTS_PATH}/${encodeURIComponent(key)}`;
}

/** The button for each transition, and what it does — the service's own wording. */
export const EXPERIMENT_ACTION_LABELS: Readonly<
  Record<ExperimentAction, { readonly label: string; readonly effect: string }>
> = {
  start: {
    label: 'Start',
    effect: 'Assigns people from the next request. The arms and the goal are fixed from now on.',
  },
  pause: {
    label: 'Pause',
    effect: 'Everyone sees the status quo and nothing is recorded; each person keeps their arm.',
  },
  resume: {
    label: 'Resume',
    effect: 'Puts each person back in the arm they had.',
  },
  conclude: {
    label: 'Conclude',
    effect: 'Ends it for good. Everyone sees the status quo and the surface is free again.',
  },
};

/** The transitions allowed from a state, in the catalogue's order. */
export function experimentActionsFor(state: ExperimentState): readonly ExperimentAction[] {
  return EXPERIMENT_ACTIONS.filter((action) => experimentTransition(state, action) !== undefined);
}

/** What an edit may change in a state (`ExperimentUpdateSchema`'s rule). */
export interface EditableFields {
  /** Name, description, audience and traffic — who is in, never which arm. */
  readonly definition: boolean;
  /** The arms' shares and the goal. */
  readonly arms: boolean;
}

export function editableFieldsFor(state: ExperimentState): EditableFields {
  if (state === 'concluded') return { definition: false, arms: false };
  return { definition: true, arms: state === 'draft' };
}

/** Only a draft may be deleted; one that ran is concluded instead. */
export function experimentDeletable(state: ExperimentState): boolean {
  return state === 'draft';
}

/** The gate that kept somebody out, as the who-is-in lookup says it. */
export const EXCLUSION_LABELS: Readonly<Record<ExperimentExclusion, string>> = {
  not_running: 'The experiment is not running, so everybody sees the status quo.',
  anonymous: 'Signed-out callers are never in an experiment.',
  flag: 'The surface’s flag keeps this person out, and an experiment never widens its flag.',
  audience: 'The experiment’s audience (country, city, platform, plan…) does not include them.',
  cohort: 'The experiment lists people, and this person is not one of them.',
  traffic: 'They fall outside the traffic share, so they are not in the experiment.',
};

/** A conversion rate as a percentage, or a dash when nobody was exposed — never 0%. */
export function rateText(rate: number | null): string {
  return rate === null ? '—' : `${(rate * 100).toFixed(1)}%`;
}

/** Basis points as the percentage an operator types. */
export function bpsText(bps: number): string {
  return `${(bps / 100).toFixed(2).replace(/\.?0+$/u, '')}%`;
}

/** The experiment holding a surface (running or paused), if any. */
export function liveExperimentOn(
  experiments: readonly Experiment[],
  surface: ExperimentSurface,
): Experiment | undefined {
  const live: readonly ExperimentState[] = LIVE_EXPERIMENT_STATES;
  return experiments.find(
    (experiment) => experiment.surface === surface && live.includes(experiment.state),
  );
}

/** The surface's variants, control first, as a form's boxes need them. */
export function surfaceVariants(surface: ExperimentSurface): readonly string[] {
  return EXPERIMENT_SURFACES.find((definition) => definition.key === surface)?.variants ?? [];
}

export function surfaceGoals(surface: ExperimentSurface): readonly string[] {
  return EXPERIMENT_SURFACES.find((definition) => definition.key === surface)?.goals ?? [];
}

/** A variant's stored share, as a box's default value in percent. */
export function weightPercentOf(
  variants: readonly ExperimentVariant[],
  key: string,
): string | undefined {
  const variant = variants.find((entry) => entry.key === key);
  return variant === undefined ? undefined : String(variant.weightBps / 100);
}

/**
 * A new draft's even split, in whole basis points with the remainder on the
 * control — so the defaults always add up to 100% exactly.
 */
export function defaultSharePercent(count: number, index: number): string {
  const each = Math.floor(10_000 / count);
  const bps = index === 0 ? 10_000 - each * (count - 1) : each;
  return String(bps / 100);
}

/** The prefix a variant's share box is named with (`weight.<variant>`). */
export const WEIGHT_FIELD_PREFIX = 'weight.';

/**
 * The share boxes as variants: percent → whole basis points, a blank box
 * leaving that variant out. `undefined` for a box that is not a number or
 * not a whole number of basis points, so the action can name it.
 */
export function variantsFromBoxes(boxes: readonly (readonly [string, string])[]): {
  readonly variants: ExperimentVariant[];
  readonly invalid: readonly string[];
} {
  const variants: ExperimentVariant[] = [];
  const invalid: string[] = [];
  for (const [key, raw] of boxes) {
    const text = raw.trim();
    if (text.length === 0) continue;
    const bps = Number(text) * 100;
    if (!Number.isFinite(bps) || Math.abs(bps - Math.round(bps)) > 1e-6) {
      invalid.push(key);
      continue;
    }
    variants.push({ key, weightBps: Math.round(bps) });
  }
  return { variants, invalid };
}

/**
 * The control a refusal lands on. The shares are one fieldset and the
 * audience one textarea, so `variants.1.weightBps` and `audience.countries.0`
 * land on those; every other path is its own box.
 */
export function experimentErrorPath(path: string): string {
  if (path === 'variants' || path.startsWith('variants.')) return 'variants';
  if (path === 'audience' || path.startsWith('audience.')) return 'audience';
  return path;
}

/** The outcomes a redirect lands with (`?done=`) — a closed list, the P52 rule. */
export const EXPERIMENT_OUTCOMES = [
  'created',
  'started',
  'paused',
  'resumed',
  'concluded',
  'deleted',
] as const;
export type ExperimentOutcome = (typeof EXPERIMENT_OUTCOMES)[number];

export const EXPERIMENT_OUTCOME_COPY: Readonly<Record<ExperimentOutcome, string>> = {
  created: 'Created as a draft. Nobody is assigned until it starts.',
  started: 'Started. People are assigned from their next request.',
  paused: 'Paused. Everyone sees the status quo and nothing is recorded.',
  resumed: 'Resumed. Each person is back in the arm they had.',
  concluded: 'Concluded. The surface is free for the next experiment.',
  deleted: 'The draft was deleted.',
};

/** The outcome a transition lands with. */
export const OUTCOME_OF_ACTION: Readonly<Record<ExperimentAction, ExperimentOutcome>> = {
  start: 'started',
  pause: 'paused',
  resume: 'resumed',
  conclude: 'concluded',
};

/** A `?done=` value narrowed to the list, or `undefined` for anything else. */
export function experimentOutcomeOf(value: unknown): ExperimentOutcome | undefined {
  return EXPERIMENT_OUTCOMES.find((outcome) => outcome === value);
}

/**
 * The who-is-in lookup's GET form, read from the address bar: nothing asked
 * (no `userId`), a query to send, or a sentence saying what is wrong with it.
 * The country is upper-cased; empty boxes are absent, not empty strings.
 */
export function assignmentQueryOf(
  params: Readonly<Record<string, string | string[] | undefined>>,
):
  | { readonly kind: 'none' }
  | { readonly kind: 'query'; readonly query: ExperimentAssignmentQuery }
  | { readonly kind: 'invalid'; readonly message: string } {
  const value = (name: string): string | undefined => {
    const raw = params[name];
    const text = typeof raw === 'string' ? raw.trim() : '';
    return text.length === 0 ? undefined : text;
  };
  const userId = value('userId');
  if (userId === undefined) return { kind: 'none' };
  const country = value('country')?.toUpperCase();
  const city = value('city');
  const platform = value('platform');
  const parsed = ExperimentAssignmentQuerySchema.safeParse({
    userId,
    ...(country === undefined ? {} : { country }),
    ...(city === undefined ? {} : { city }),
    ...(platform === undefined ? {} : { platform }),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      kind: 'invalid',
      message: `${issue?.path.join('.') || 'The lookup'}: ${issue?.message ?? 'not readable'}`,
    };
  }
  return { kind: 'query', query: parsed.data };
}
