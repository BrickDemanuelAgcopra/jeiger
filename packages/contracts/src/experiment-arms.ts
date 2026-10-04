/**
 * What each experiment arm renders — the tables every client draws from
 * (TASK-105c · `FLAG-1`; PRD §12 q1076; ADR-160 §1, §7).
 *
 * Born in `apps/web/src/lib/experiment-arms.ts` and moved here at TASK-105e,
 * when the phone needed the same answers: a second copy could _decide
 * differently_ — the web holding Suggest a Date back for an arm the phone
 * shows it to — which is the bar for a rule living in contracts.
 *
 * An arm is a string the server chose, or `null` — the status quo. These
 * tables are keyed by the **catalogue's** variants (`EXPERIMENT_SURFACES`), so
 * a variant added there without a rendering here fails the typecheck, and a
 * string this build does not know (a newer API, a typo in a row) renders the
 * control rather than something invented.
 *
 * The `bee_pilot` surface has no table: whether Bee is offered is the API's
 * answer (`GET /me/dating/bee`), which already asks the arm.
 */

import {
  experimentControl,
  type EXPERIMENT_SURFACES,
  type ExperimentSurface,
} from './experiments.js';

type SurfaceDefinition<K extends ExperimentSurface> = Extract<
  (typeof EXPERIMENT_SURFACES)[number],
  { readonly key: K }
>;

/** The variants the catalogue defines for `K`. */
export type ExperimentArmOf<K extends ExperimentSurface> = SurfaceDefinition<K>['variants'][number];

function lookup<K extends ExperimentSurface, V>(
  surface: K,
  table: Readonly<Record<ExperimentArmOf<K>, V>>,
  arm: string | null,
): V {
  const key = (
    arm !== null && Object.hasOwn(table, arm) ? arm : experimentControl(surface)
  ) as ExperimentArmOf<K>;
  return table[key];
}

/* ------------------------------------------------------------- Liked You */

export type LikedYouLayout = 'grid' | 'list';

/** `grid` is today's page (the control); `list` is one person per row. */
export const LIKED_YOU_LAYOUTS = {
  grid: 'grid',
  list: 'list',
} as const satisfies Readonly<Record<ExperimentArmOf<'liked_you_layout'>, LikedYouLayout>>;

export function likedYouLayoutOf(arm: string | null): LikedYouLayout {
  return lookup('liked_you_layout', LIKED_YOU_LAYOUTS, arm);
}

/* -------------------------------------------------------- Suggest a Date */

/** Whether the arm offers Suggest a Date: `shown` is today (the control), `hidden` holds it back. */
export const SUGGEST_A_DATE_OFFERED = {
  shown: true,
  hidden: false,
} as const satisfies Readonly<Record<ExperimentArmOf<'suggest_a_date'>, boolean>>;

/**
 * Whether a match offers Suggest a Date: the `suggest_a_date` flag admits the
 * person (q406), and the arm does not hold it back. The arm never widens the
 * flag — an experiment runs inside its flag's audience (ADR-160 §2).
 */
export function suggestADateOffered(flagOn: boolean, arm: string | null): boolean {
  return flagOn && lookup('suggest_a_date', SUGGEST_A_DATE_OFFERED, arm);
}
