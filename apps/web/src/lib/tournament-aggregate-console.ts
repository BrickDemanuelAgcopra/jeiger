/**
 * TASK-247a (`TRN-10`; PRD §12 q1388, q1389, q1393, q1394): the organizer
 * console's golf and bowling forms, read into the TASK-247 routes' bodies.
 * Read here — not in the `'use server'` actions file — so the forms' tests and
 * the actions agree on the control names and the reading, and judged with the
 * contracts schemas the API applies (`GolfCourseSchema`,
 * `TournamentStartListInputSchema`, `StepladderGameInputSchema`), so a wrong
 * box is named before any request.
 *
 * - **Course card** (`PUT …/course`): `name`, `tee`, `courseRating`,
 *   `slopeRating`, and two lists separated by commas — `pars` and
 *   `strokeIndexes`, one number per hole in hole order.
 * - **Start list** (`POST …/rounds/:round/start-list`): `round`, `start`
 *   (`tee_times`, `shotgun`, `lanes`), the first start as a `date` and a `time`
 *   box read in the tournament's zone (never `datetime-local`, q1211), and per
 *   start `interval` and `tees` (`1` or `1,10`), `groupsPerHole`, or
 *   `squadMinutes`, `firstLane`, `pairs`.
 * - **Stepladder game** (`POST …/stepladder/games`): `a` and `b` (scratch pins),
 *   `winner` (empty, `a` or `b` — the roll-off) and `version` as read.
 */

import {
  GolfCourseSchema,
  StepladderGameInputSchema,
  TournamentStartListInputSchema,
  zonedLocalToIso,
  type GolfCourse,
  type StepladderGameInput,
  type TournamentGolfCourseView,
  type TournamentStartListInput,
} from '@jeiger/contracts';

/** One box's text, `undefined` when empty. */
function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** A number in a box (decimals allowed), `Number.NaN` when empty or not a number. */
function numberOf(form: FormData, name: string): number {
  const typed = text(form, name);
  return typed !== undefined && /^-?\d+(?:\.\d+)?$/u.test(typed) ? Number(typed) : Number.NaN;
}

/** A whole number in a box, `undefined` when empty, `Number.NaN` when not whole. */
function wholeOf(form: FormData, name: string): number | undefined {
  const typed = text(form, name);
  if (typed === undefined) return undefined;
  return /^\d+$/u.test(typed) ? Number(typed) : Number.NaN;
}

/** A list of whole numbers separated by commas (or spaces); `NaN` where an item is not one. */
export function numberListOf(value: string): number[] {
  return value
    .split(/[\s,]+/u)
    .filter((item) => item.length > 0)
    .map((item) => (/^\d+$/u.test(item) ? Number(item) : Number.NaN));
}

/** A list as its box reads. */
export function numberListText(values: readonly number[]): string {
  return values.map(String).join(', ');
}

export type Read<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly paths: readonly string[] };

/* ------------------------------------------------------------- the course */

export interface CourseBoxes {
  readonly name: string;
  readonly tee: string;
  readonly courseRating: string;
  readonly slopeRating: string;
  readonly pars: string;
  readonly strokeIndexes: string;
}

/** The boxes a stored course fills (all empty before one is set). */
export function courseBoxesOf(course: TournamentGolfCourseView | null): CourseBoxes {
  if (course === null) {
    return { name: '', tee: '', courseRating: '', slopeRating: '', pars: '', strokeIndexes: '' };
  }
  return {
    name: course.name,
    tee: course.tee,
    courseRating: course.courseRating.toFixed(1),
    slopeRating: String(course.slopeRating),
    pars: numberListText(course.holes.map((hole) => hole.par)),
    strokeIndexes: numberListText(course.holes.map((hole) => hole.strokeIndex)),
  };
}

const COURSE_FIELDS = new Set(['name', 'tee', 'courseRating', 'slopeRating']);

/**
 * The course a form describes, or the boxes that are wrong. Pars and stroke
 * indexes are paired by position, so two lists of different lengths name both.
 */
export function courseFromForm(form: FormData): Read<GolfCourse> {
  const pars = numberListOf(text(form, 'pars') ?? '');
  const strokeIndexes = numberListOf(text(form, 'strokeIndexes') ?? '');
  const body = {
    name: text(form, 'name') ?? '',
    tee: text(form, 'tee') ?? '',
    courseRating: numberOf(form, 'courseRating'),
    slopeRating: numberOf(form, 'slopeRating'),
    holes: pars.map((par, index) => ({ par, strokeIndex: strokeIndexes[index] ?? Number.NaN })),
  };
  const paths = new Set<string>();
  if (pars.length !== strokeIndexes.length) {
    paths.add('pars');
    paths.add('strokeIndexes');
  }
  const parsed = GolfCourseSchema.safeParse(body);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const [head, , leaf] = issue.path;
      if (typeof head === 'string' && COURSE_FIELDS.has(head)) paths.add(head);
      else if (leaf === 'par') paths.add('pars');
      else if (leaf === 'strokeIndex') paths.add('strokeIndexes');
      else {
        // The card as a whole (9 or 18 holes, each stroke index once).
        paths.add('pars');
        paths.add('strokeIndexes');
      }
    }
  }
  if (!parsed.success || paths.size > 0) return { ok: false, paths: [...paths] };
  return { ok: true, value: parsed.data };
}

/* --------------------------------------------------------- the start list */

/** The starts a division's sport offers, in the order the form lists them. */
export function startsFor(
  sport: 'golf' | 'bowling',
  startTypes: readonly ('tee_times' | 'shotgun')[],
): readonly ('tee_times' | 'shotgun' | 'lanes')[] {
  return sport === 'bowling' ? ['lanes'] : startTypes;
}

/** A start list form's round, or `null` when it is not 1…`rounds`. */
export function roundOf(form: FormData, rounds: number): number | null {
  const round = wholeOf(form, 'round');
  return round !== undefined && Number.isInteger(round) && round >= 1 && round <= rounds
    ? round
    : null;
}

/**
 * The start list a form describes in the tournament's `timezone`, or the boxes
 * that are wrong. The date and time are one instant: either wrong names both.
 */
export function startListFromForm(
  form: FormData,
  timezone: string,
): Read<TournamentStartListInput> {
  const start = text(form, 'start');
  const at = zonedLocalToIso(
    { date: text(form, 'date') ?? '', time: text(form, 'time') ?? '' },
    timezone,
  );
  const body =
    start === 'tee_times'
      ? {
          start,
          firstTeeAt: at ?? '',
          ...(wholeOf(form, 'interval') === undefined
            ? {}
            : { intervalMinutes: wholeOf(form, 'interval') }),
          tees: text(form, 'tees') === '1,10' ? [1, 10] : [1],
        }
      : start === 'shotgun'
        ? { start, at: at ?? '', groupsPerHole: text(form, 'groupsPerHole') === '2' ? 2 : 1 }
        : {
            start,
            firstSquadAt: at ?? '',
            squadMinutes: wholeOf(form, 'squadMinutes') ?? Number.NaN,
            firstLane: wholeOf(form, 'firstLane') ?? Number.NaN,
            pairs: wholeOf(form, 'pairs') ?? Number.NaN,
          };
  const parsed = TournamentStartListInputSchema.safeParse(body);
  if (parsed.success && at !== undefined) return { ok: true, value: parsed.data };
  const paths = new Set<string>();
  if (at === undefined) {
    paths.add('date');
    paths.add('time');
  }
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const head = issue.path[0];
      if (head === 'intervalMinutes') paths.add('interval');
      else if (head === 'squadMinutes' || head === 'firstLane' || head === 'pairs') paths.add(head);
      else if (head === 'start') paths.add('start');
      else if (head !== 'firstTeeAt' && head !== 'at' && head !== 'firstSquadAt') {
        paths.add(String(head));
      }
    }
  }
  return { ok: false, paths: [...paths] };
}

/* ---------------------------------------------------- the stepladder game */

/** The next stepladder game a form describes, or the boxes that are wrong. */
export function stepladderGameFromForm(form: FormData): Read<StepladderGameInput> {
  const winner = text(form, 'winner');
  const parsed = StepladderGameInputSchema.safeParse({
    a: wholeOf(form, 'a') ?? Number.NaN,
    b: wholeOf(form, 'b') ?? Number.NaN,
    winner: winner === 'a' || winner === 'b' ? winner : null,
    version: wholeOf(form, 'version') ?? 0,
  });
  if (parsed.success) return { ok: true, value: parsed.data };
  const paths = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));
  return { ok: false, paths: [...paths] };
}
