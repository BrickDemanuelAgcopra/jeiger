/**
 * Golf and bowling cards on the web (TASK-247 · `TRN-3`, `TRN-10`; PRD §12
 * q1387–q1394): reading a card form into the API's body, and the figures the
 * leaderboard words.
 *
 * A card form names its boxes by position — `score-<n>` for each hole or game
 * (empty = not entered yet), and per player either `index-<n>`, `source-<n>`,
 * `date-<n>` (golf: the Handicap Index **as entered**, its source and date —
 * JEIGER never issues one, q1356) or `average-<n>`, `averageGames-<n>`
 * (bowling). The strict contracts schema decides what is legal; the rules
 * (holes, games, 0–300) are the API's answer.
 */

import {
  BOWLING_CARD_SLOTS_MAX,
  TournamentScorecardInputSchema,
  type TournamentScorecardInput,
  type TournamentScorecardView,
} from '@jeiger/contracts';

/** One box's text, `undefined` when empty. */
function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** A whole number in a box, `null` when empty, `Number.NaN` when not a number. */
function count(form: FormData, name: string): number | null {
  const typed = text(form, name);
  if (typed === undefined) return null;
  return /^-?\d+$/u.test(typed) ? Number(typed) : Number.NaN;
}

/** A box's count, clamped to `[0, max]` (the hidden `slots` and `players`). */
function bounded(form: FormData, name: string, max: number): number {
  const value = count(form, name);
  return value === null || !Number.isInteger(value) ? 0 : Math.min(Math.max(value, 0), max);
}

export type ScorecardRead =
  | { readonly ok: true; readonly input: TournamentScorecardInput }
  | { readonly ok: false; readonly paths: readonly string[] };

/** The card a form describes, or the boxes that are wrong. */
export function scorecardInputOf(form: FormData): ScorecardRead {
  const sport = text(form, 'sport');
  // TASK-247b (q1411): a summed bowling team's card holds every member's series;
  // TASK-247c (q1415): a four-ball side's card both partners' holes, partner by
  // partner — the form's hidden `slots` is then the whole card, read in order.
  const slots = bounded(form, 'slots', BOWLING_CARD_SLOTS_MAX);
  const players = bounded(form, 'players', 5);
  const scores = Array.from({ length: slots }, (_, index) => count(form, `score-${String(index)}`));
  const bad = scores.flatMap((score, index) =>
    score !== null && !Number.isInteger(score) ? [`score-${String(index)}`] : [],
  );
  const version = count(form, 'version') ?? 0;
  const body =
    sport === 'golf'
      ? {
          sport,
          scores,
          players: Array.from({ length: players }, (_, index) => ({
            handicapIndex: Number(text(form, `index-${String(index)}`) ?? Number.NaN),
            source: text(form, `source-${String(index)}`) ?? '',
            date: text(form, `date-${String(index)}`) ?? '',
          })),
          version,
        }
      : {
          sport,
          scores,
          players: Array.from({ length: players }, (_, index) => ({
            average: count(form, `average-${String(index)}`),
            averageGames: count(form, `averageGames-${String(index)}`) ?? 0,
          })),
          version,
        };
  const parsed = TournamentScorecardInputSchema.safeParse(body);
  if (bad.length > 0 || !parsed.success) {
    const paths = parsed.success
      ? []
      : parsed.error.issues.map((issue) => {
          const [head, position, leaf] = issue.path;
          if (head === 'scores') return `score-${String(position)}`;
          if (head === 'players' && typeof leaf === 'string') {
            const name = leaf === 'handicapIndex' ? 'index' : leaf;
            return `${name}-${String(position)}`;
          }
          return String(head);
        });
    return { ok: false, paths: [...new Set([...bad, ...paths])] };
  }
  return { ok: true, input: parsed.data };
}

/** Golf to par as people write it: "E", "+3", "−2". */
export function toParText(value: number | null): string {
  if (value === null) return '–';
  if (value === 0) return 'E';
  return value > 0 ? `+${String(value)}` : `−${String(-value)}`;
}

/** The cards of one round this viewer may record. */
export function recordableCards(
  cards: readonly TournamentScorecardView[],
): TournamentScorecardView[] {
  return cards.filter((card) => card.canRecord);
}
