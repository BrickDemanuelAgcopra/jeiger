/**
 * Events ▸ Tournaments and ▸ Tournament Rulesets — the pure half (TASK-244f ·
 * `TRN-1`, `TRN-2`; PDD §8.14, PRD §12 q1353).
 *
 * ## The ruleset form is drawn from the sport's schema
 *
 * A sport's rules are a strict zod schema in `@jeiger/contracts`
 * (`TournamentRulesetSettingsSchema`, one branch per sport). The form is not
 * written per sport: {@link settingsFieldsFor} reads the branch through zod's
 * own JSON Schema export (`z.toJSONSchema`) and turns each property into a
 * control — a fixed value, a choice (an enum or a union of literals), a number
 * with its bounds, an ordered list of an enum's values, a switch, or JSON for a
 * shape it does not know. A new sport is a new branch in contracts and a row in
 * {@link RULESET_PRESETS}; nothing here changes. What the schema cannot say —
 * a field's words — is {@link SETTINGS_LABELS}, with a readable fallback.
 *
 * The boxes are read back by {@link settingsFromForm} into exactly what the
 * schema parses, and a refusal (the schema's here, the API's `details.path`
 * there) lands on its field through {@link settingsErrorPath}.
 *
 * Not `server-only`: the form component and its tests import it.
 */

import { z } from 'zod';
import {
  BASKETBALL_FIBA_2026_PRESET,
  BOWLING_USBC_2026_PRESET,
  GOLF_WHS_2024_PRESET,
  PICKLEBALL_USAP_2026_PRESET,
  VOLLEYBALL_FIVB_2025_PRESET,
  TABLE_TENNIS_ITTF_2026_PRESET,
  TENNIS_USTA_FAC_2025_PRESET,
  RULESET_SPORTS,
  RULESET_STATUSES,
  TOURNAMENT_STATUSES,
  TournamentRulesetSettingsSchema,
  type FieldError,
  type RulesetStatus,
  type TournamentFeeBillStatus,
  type TournamentRulesetSettings,
  type TournamentSport,
  type TournamentStatus,
} from '@jeiger/contracts';

/* ------------------------------------------------------------------- paths */

export const TOURNAMENTS_PATH = '/events/tournaments';
export const RULESETS_PATH = '/events/tournament-rulesets';

export function tournamentPath(id: string): string {
  return `${TOURNAMENTS_PATH}/${encodeURIComponent(id)}`;
}

export function rulesetPath(id: string): string {
  return `${RULESETS_PATH}/${encodeURIComponent(id)}`;
}

/** One page of the tournament list, under the API's maximum of 100. */
export const TOURNAMENT_PAGE_SIZE = 25;

/** The permission each half of the console asks (the admin controller's constants). */
export const TOURNAMENT_PERMISSIONS = {
  read: 'permission.community.read',
  rulesets: 'permission.tournament.rulesets',
  feeBillRead: 'permission.analytics.view',
  feeBillWaive: 'permission.finance.manage',
  cancel: 'permission.community.manage',
} as const;

/* --------------------------------------------------------------- outcomes */

/** What a redirect after a write says, read back through this closed list. */
export const TOURNAMENT_OUTCOMES = {
  created: 'Created as a draft. Edit it below, then publish it.',
  versioned: 'A new draft version, copied from the one you came from.',
  published:
    'Published. This version is now immutable; tournaments published from now on may take it.',
  retired: 'Retired. No new tournament may take this version; tournaments that took it keep it.',
  waived: 'The fee bill is waived.',
  cancelled: 'Cancelled. Every paid entry is being refunded, and the players are told.',
} as const;
export type TournamentOutcome = keyof typeof TOURNAMENT_OUTCOMES;

export function tournamentOutcomeOf(value: unknown): TournamentOutcome | undefined {
  return typeof value === 'string' && Object.hasOwn(TOURNAMENT_OUTCOMES, value)
    ? (value as TournamentOutcome)
    : undefined;
}

/** The statuses `POST /admin/tournaments/:id/cancel` moves from (any before `completed`). */
export function tournamentCancellable(status: string): boolean {
  return status !== 'completed' && status !== 'cancelled' && status !== 'archived';
}

/* ------------------------------------------------------- ruleset lifecycle */

export const RULESET_MOVES = ['publish', 'retire', 'version'] as const;
export type RulesetMove = (typeof RULESET_MOVES)[number];

/**
 * The moves the service accepts from a status: publish a draft, retire a
 * published version, and make the next version from a published or retired
 * one (the service would copy a draft too, but a draft is edited, not copied).
 */
export function rulesetMovesFor(status: RulesetStatus): readonly RulesetMove[] {
  switch (status) {
    case 'draft':
      return ['publish'];
    case 'published':
      return ['retire', 'version'];
    case 'retired':
      return ['version'];
  }
}

export const RULESET_MOVE_LABELS: Readonly<
  Record<RulesetMove, { readonly label: string; readonly effect: string }>
> = {
  publish: {
    label: 'Publish',
    effect:
      'Freezes this version. Tournaments published later may take it; it can never be edited.',
  },
  retire: {
    label: 'Retire',
    effect:
      'No new tournament may take this version. Tournaments that took it keep their snapshot.',
  },
  version: {
    label: 'New version',
    effect: 'A new draft under the same key, copied from this version.',
  },
};

export const OUTCOME_OF_RULESET_MOVE: Readonly<Record<RulesetMove, TournamentOutcome>> = {
  publish: 'published',
  retire: 'retired',
  version: 'versioned',
};

export function rulesetMoveOf(value: unknown): RulesetMove | undefined {
  return typeof value === 'string' && (RULESET_MOVES as readonly string[]).includes(value)
    ? (value as RulesetMove)
    : undefined;
}

export const RULESET_STATUS_TONES: Readonly<
  Record<RulesetStatus, 'neutral' | 'success' | 'warning'>
> = {
  draft: 'warning',
  published: 'success',
  retired: 'neutral',
};

/** A fee bill an administrator may waive (the service's own rule: pending or failed). */
export function feeBillWaivable(status: TournamentFeeBillStatus): boolean {
  return status === 'pending' || status === 'failed';
}

/* ------------------------------------------------------------- list filters */

type Params = Readonly<Record<string, string | string[] | undefined>>;

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function tournamentStatusFilterOf(params: Params): TournamentStatus | undefined {
  const value = one(params['status']);
  return (TOURNAMENT_STATUSES as readonly string[]).includes(value ?? '')
    ? (value as TournamentStatus)
    : undefined;
}

export function offsetOf(params: Params): number {
  const value = one(params['offset']);
  return value !== undefined && /^\d{1,6}$/u.test(value) ? Number(value) : 0;
}

export function rulesetFilterOf(params: Params): {
  readonly sport?: TournamentSport;
  readonly status?: RulesetStatus;
} {
  const sport = one(params['sport']);
  const status = one(params['status']);
  return {
    ...(RULESET_SPORTS.includes(sport as TournamentSport)
      ? { sport: sport as TournamentSport }
      : {}),
    ...((RULESET_STATUSES as readonly string[]).includes(status ?? '')
      ? { status: status as RulesetStatus }
      : {}),
  };
}

/** Rulesets grouped by key (alphabetical), each key's versions newest first. */
export function rulesetsByKey<T extends { readonly key: string; readonly version: number }>(
  rows: readonly T[],
): readonly T[] {
  return rows.toSorted((a, b) =>
    a.key === b.key ? b.version - a.version : a.key < b.key ? -1 : 1,
  );
}

/* ----------------------------------------------- the schema-driven settings */

/** A starting point per sport: the preset a new ruleset opens with. */
export const RULESET_PRESETS: Readonly<
  Partial<Record<TournamentSport, TournamentRulesetSettings>>
> = {
  pickleball: PICKLEBALL_USAP_2026_PRESET,
  tennis: TENNIS_USTA_FAC_2025_PRESET,
  table_tennis: TABLE_TENNIS_ITTF_2026_PRESET,
  // TASK-246: one starting point per sport — FIVB and FIBA five-a-side. The USAV and FIBA 3x3
  // presets (`VOLLEYBALL_USAV_2026_PRESET`, `BASKETBALL_FIBA_3X3_2026_PRESET`) differ only in
  // numbers an administrator edits here (sets, rosters, variant, score limit).
  volleyball: VOLLEYBALL_FIVB_2025_PRESET,
  basketball: BASKETBALL_FIBA_2026_PRESET,
  // TASK-247: the WHS individual card and the USBC-style handicap event. The scramble
  // (`GOLF_SCRAMBLE_WHS_2024_PRESET`) and Baker (`BOWLING_BAKER_2026_PRESET`) presets differ
  // only in numbers an administrator edits here (team size, allowances, competitions).
  golf: GOLF_WHS_2024_PRESET,
  bowling: BOWLING_USBC_2026_PRESET,
};

/** The words a field's key cannot carry. A key missing here is drawn from its name. */
export const SETTINGS_LABELS: Readonly<Record<string, string>> = {
  sport: 'Sport',
  scoring: 'Scoring',
  gamesPerMatch: 'Games per match',
  finalGamesPerMatch: 'Games in a final',
  pointsToWin: 'Points to win',
  winBy: 'Win by',
  pointCap: 'Point cap',
  formats: 'Formats',
  entryKinds: 'Entry kinds',
  tiebreakOrder: 'Tiebreak order',
  matchMinutes: 'Minutes per match (estimate)',
  // TASK-245: tennis.
  setsPerMatch: 'Sets per match',
  finalSetsPerMatch: 'Sets in a final',
  gamesPerSet: 'Games per set',
  tiebreakAt: 'Set tiebreak at games-all',
  tiebreakPoints: 'Set tiebreak points',
  finalSet: 'Deciding set',
  matchTiebreakPoints: 'Match tiebreak points',
  // TASK-246: volleyball, basketball and the team-sport scheduling numbers.
  pointsPerSet: 'Points per set',
  decidingSetPoints: 'Points in the deciding set',
  decidingSetCap: 'Deciding-set point cap',
  variant: 'Variant (five-a-side or 3x3)',
  periods: 'Periods',
  periodMinutes: 'Minutes per period',
  scoreLimit: 'Score limit (3x3 sudden death)',
  differentialCap: 'Point differential cap (standings)',
  rosterMin: 'Fewest players on a roster',
  rosterMax: 'Most players on a roster',
  coachesMax: 'Most coaches on a roster',
  minRestMinutes: 'Rest between matches (minutes)',
  maxMatchesPerDay: 'Most matches a team plays in a day',
  // TASK-247: golf (WHS Appendix C allowances on an entered index, q1387–q1390).
  holes: 'Holes in a round',
  rounds: 'Rounds',
  competitions: 'Competitions a round feeds',
  strokeNetAllowancePercent: 'Net stroke play allowance (%)',
  stablefordAllowancePercent: 'Stableford allowance (%)',
  scrambleTeamSize: 'Players on a scramble team',
  scrambleAllowancePercents: 'Scramble allowances, lowest handicap first (%)',
  maxHandicapIndex: 'Highest Handicap Index accepted',
  countbackHoles: 'Countback on the last N holes, in order',
  startTypes: 'Starts offered',
  groupSize: 'Players in a group',
  teeIntervalMinutes: 'Minutes between tee times',
  // TASK-247: bowling (USBC-style handicap, q1391–q1394).
  gamesPerRound: 'Games in a round',
  handicapBasis: 'Handicap basis (pins)',
  handicapPercent: 'Handicap percentage (%)',
  handicapCap: 'Most handicap a game (pins)',
  minimumAverageGames: 'Games an entering average needs',
  assignedAverage: 'Average given to a bowler without one',
  bakerPlayers: 'Players on a Baker team',
  perPair: 'Bowlers on a pair of lanes',
  movePairsEachGame: 'Pairs moved right after each game',
  stepladderFinalists: 'Stepladder finalists',
  // TASK-247b (q1408, q1411): optional, left out when empty.
  matchPlay: 'Match play (JSON; empty for none)',
  teamFormat: 'Team format (none = Baker)',
  // TASK-247c (q1415): present exactly when four-ball stroke play is a competition.
  fourBallStrokeAllowancePercent: 'Four-ball stroke play allowance (%; empty for none)',
};

export type ChoiceValue = string | number;

export type SettingsField =
  | { readonly kind: 'fixed'; readonly name: string; readonly value: ChoiceValue }
  | {
      readonly kind: 'choice';
      readonly name: string;
      readonly options: readonly ChoiceValue[];
      readonly nullable: boolean;
      /** TASK-247b (q1378): an optional field — "None" leaves it out of the settings. */
      readonly optional?: true;
    }
  | {
      readonly kind: 'number';
      readonly name: string;
      readonly integer: boolean;
      readonly min: number | undefined;
      readonly max: number | undefined;
      readonly nullable: boolean;
    }
  | {
      readonly kind: 'ordered';
      readonly name: string;
      readonly options: readonly string[];
      readonly minItems: number;
    }
  | { readonly kind: 'boolean'; readonly name: string }
  | {
      readonly kind: 'json';
      readonly name: string;
      /** TASK-247b (q1378): an optional field — an empty box leaves it out of the settings. */
      readonly optional?: true;
    };

type Json = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isChoice(value: unknown): value is ChoiceValue {
  return typeof value === 'string' || typeof value === 'number';
}

/** A JSON Schema node with its `{ type: 'null' }` branch removed, and whether it had one. */
function withoutNull(node: Json): { readonly node: Json; readonly nullable: boolean } {
  const branches = node['anyOf'];
  if (!Array.isArray(branches)) return { node, nullable: false };
  const rest = branches.filter((branch) => !(isObject(branch) && branch['type'] === 'null'));
  if (rest.length === branches.length) return { node, nullable: false };
  const only = rest.length === 1 && isObject(rest[0]) ? rest[0] : { anyOf: rest };
  return { node: only, nullable: true };
}

/** A node's literal values: `const`, `enum`, or `anyOf` of those; `undefined` when it is not one. */
function literalsOf(node: Json): readonly ChoiceValue[] | undefined {
  if (isChoice(node['const'])) return [node['const']];
  const values = node['enum'];
  if (Array.isArray(values) && values.every(isChoice)) return values;
  const branches = node['anyOf'];
  if (Array.isArray(branches) && branches.length > 0) {
    const all: ChoiceValue[] = [];
    for (const branch of branches) {
      const inner = isObject(branch) ? literalsOf(branch) : undefined;
      if (inner === undefined) return undefined;
      all.push(...inner);
    }
    return all;
  }
  return undefined;
}

function numberOrUndefined(value: unknown): number | undefined {
  // `z.int()` with no bound exports the safe-integer range; that is no bound to state.
  return typeof value === 'number' && Math.abs(value) < Number.MAX_SAFE_INTEGER ? value : undefined;
}

function fieldOf(name: string, property: Json, required: boolean): SettingsField {
  const { node, nullable } = withoutNull(property);
  const literals = literalsOf(node);
  // TASK-247b (q1378): an optional field (golf's `matchPlay`, bowling's `teamFormat`) is
  // omitted when it has its old meaning, so its control may be left empty — never fixed,
  // and never sent as `null`, which the strict schema refuses.
  if (!required) {
    return literals === undefined
      ? { kind: 'json', name, optional: true }
      : { kind: 'choice', name, options: literals, nullable: true, optional: true };
  }
  if (literals !== undefined) {
    return literals.length === 1 && !nullable && isChoice(node['const'])
      ? { kind: 'fixed', name, value: literals[0] as ChoiceValue }
      : { kind: 'choice', name, options: literals, nullable };
  }
  if (node['type'] === 'integer' || node['type'] === 'number') {
    return {
      kind: 'number',
      name,
      integer: node['type'] === 'integer',
      min: numberOrUndefined(node['minimum']),
      max: numberOrUndefined(node['maximum']),
      nullable,
    };
  }
  if (node['type'] === 'boolean' && !nullable) return { kind: 'boolean', name };
  if (node['type'] === 'array' && !nullable && isObject(node['items'])) {
    const options = literalsOf(node['items']);
    if (options !== undefined && options.every((option) => typeof option === 'string')) {
      const minItems = node['minItems'];
      return {
        kind: 'ordered',
        name,
        options: options as readonly string[],
        minItems: typeof minItems === 'number' ? minItems : 0,
      };
    }
  }
  return { kind: 'json', name };
}

/** The settings schema of one sport: its branch of the discriminated union, or `undefined`. */
export function settingsSchemaFor(sport: TournamentSport): z.ZodType | undefined {
  return TournamentRulesetSettingsSchema.options.find((branch) => {
    const exported = z.toJSONSchema(branch) as Json;
    const properties = exported['properties'];
    return isObject(properties) && isObject(properties['sport'])
      ? properties['sport']['const'] === sport
      : false;
  });
}

/** The controls a schema draws, in its own property order. */
export function settingsFieldsOf(schema: z.ZodType): readonly SettingsField[] {
  const exported = z.toJSONSchema(schema) as Json;
  const properties = exported['properties'];
  if (!isObject(properties)) return [];
  const required = Array.isArray(exported['required']) ? exported['required'] : [];
  return Object.entries(properties).map(([name, property]) =>
    fieldOf(name, isObject(property) ? property : {}, required.includes(name)),
  );
}

/** The controls a sport's ruleset form draws; empty for a sport with no schema yet. */
export function settingsFieldsFor(sport: TournamentSport): readonly SettingsField[] {
  const schema = settingsSchemaFor(sport);
  return schema === undefined ? [] : settingsFieldsOf(schema);
}

/** The `name` of a field's control in the form. */
export function settingsControlName(field: string): string {
  return `settings.${field}`;
}

/** The `name` of one position of an ordered list. */
export function orderedControlName(field: string, position: number): string {
  return `settings.${field}.${position}`;
}

/** `pointsToWin` → "Points to win", for a key {@link SETTINGS_LABELS} does not name. */
export function settingsLabel(name: string): string {
  const known = SETTINGS_LABELS[name];
  if (known !== undefined) return known;
  const words = name
    .replaceAll(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replaceAll('_', ' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `side_out` → "side out"; a number as written. */
export function choiceLabel(value: ChoiceValue): string {
  return typeof value === 'number' ? String(value) : value.replaceAll('_', ' ');
}

/** A hint stating what the schema allows, so a refusal is never the first time it is said. */
export function settingsHint(field: SettingsField): string | undefined {
  switch (field.kind) {
    case 'number': {
      const range =
        field.min !== undefined && field.max !== undefined
          ? `${field.min} to ${field.max}`
          : field.min !== undefined
            ? `${field.min} or more`
            : field.max !== undefined
              ? `${field.max} or less`
              : 'A number';
      const whole = field.integer ? ', whole' : '';
      return field.nullable ? `${range}${whole}. Leave empty for none.` : `${range}${whole}.`;
    }
    case 'choice':
      return field.nullable ? 'None means the rule does not apply.' : undefined;
    case 'ordered':
      return field.minItems > 0
        ? `In order; at least ${field.minItems}. Leave the rest empty.`
        : 'In order. Leave the rest empty.';
    case 'json':
      return 'JSON, as the schema expects it.';
    default:
      return undefined;
  }
}

/** The text a stored value puts in its box (`null` is an empty box). */
export function settingsBoxValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

/** Something that answers a form control's value by name — `FormData` or a test's map. */
export interface FormReader {
  get(name: string): FormDataEntryValue | null;
}

function textOf(form: FormReader, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The boxes read back into the object the schema parses. Nothing is coerced
 * past what the box says: an unreadable number is `NaN` (the schema names it),
 * an empty nullable box is `null`, and an ordered list keeps its positions'
 * order with the empty ones dropped.
 */
export function settingsFromForm(
  fields: readonly SettingsField[],
  form: FormReader,
): Record<string, unknown> {
  const settings: Record<string, unknown> = {};
  for (const field of fields) {
    const name = settingsControlName(field.name);
    switch (field.kind) {
      case 'fixed':
        settings[field.name] = field.value;
        break;
      case 'choice': {
        const text = textOf(form, name);
        if (text === '' && field.nullable) {
          settings[field.name] = null;
          break;
        }
        const match = field.options.find((option) => String(option) === text);
        settings[field.name] = match ?? text;
        break;
      }
      case 'number': {
        const text = textOf(form, name);
        if (text === '' && field.nullable) settings[field.name] = null;
        else settings[field.name] = /^-?\d+(\.\d+)?$/u.test(text) ? Number(text) : Number.NaN;
        break;
      }
      case 'ordered': {
        const picked: string[] = [];
        for (let position = 0; position < field.options.length; position += 1) {
          const text = textOf(form, orderedControlName(field.name, position));
          if (text !== '') picked.push(text);
        }
        settings[field.name] = picked;
        break;
      }
      case 'boolean':
        settings[field.name] = form.get(name) !== null;
        break;
      case 'json': {
        const text = textOf(form, name);
        try {
          settings[field.name] = text === '' ? null : (JSON.parse(text) as unknown);
        } catch {
          settings[field.name] = text;
        }
        break;
      }
    }
    // TASK-247b (q1378): an optional field left empty is left out, never sent as `null`.
    if ('optional' in field && field.optional === true && settings[field.name] === null) {
      delete settings[field.name];
    }
  }
  return settings;
}

/**
 * Where a refusal lands: a path naming a settings field (the schema's issue
 * path, or the API's `details.path`, which is relative to `settings`) becomes
 * that field's control; anything else (`key`, `name`) is a box of its own.
 */
export function settingsErrorPath(
  fields: readonly SettingsField[],
  path: string | readonly PropertyKey[],
): string {
  const parts = typeof path === 'string' ? path.split('.') : path.map(String);
  const head = parts[0] === 'settings' ? parts[1] : parts[0];
  if (head !== undefined && fields.some((field) => field.name === head)) {
    return settingsControlName(head);
  }
  return parts.join('.');
}

/** The sentence a field's refusal is worded with: its rule, never zod's own words. */
export function settingsSentence(field: SettingsField): string {
  const label = settingsLabel(field.name);
  switch (field.kind) {
    case 'choice':
      return `${label}: choose one of ${field.options.map(choiceLabel).join(', ')}.`;
    case 'ordered':
      return field.minItems > 0
        ? `${label}: at least ${field.minItems}, each once.`
        : `${label}: each value once.`;
    case 'json':
      return `${label}: JSON the schema accepts.`;
    default:
      return `${label}: ${settingsHint(field) ?? 'not a value the rules accept.'}`;
  }
}

/**
 * A settings refusal from the schema, one sentence per field. A refinement's
 * own message (`custom`: "a point cap is above the target") is the rule's
 * words and is kept; every other issue is worded by {@link settingsSentence}.
 */
export function settingsFieldErrors(
  fields: readonly SettingsField[],
  error: z.ZodError,
): FieldError[] {
  const seen = new Set<string>();
  const errors: FieldError[] = [];
  for (const issue of error.issues) {
    const path = settingsErrorPath(fields, issue.path);
    if (seen.has(path)) continue;
    seen.add(path);
    const field = fields.find((entry) => settingsControlName(entry.name) === path);
    const message =
      issue.code === 'custom' || field === undefined ? issue.message : settingsSentence(field);
    errors.push({ path, code: issue.code, message });
  }
  return errors;
}

/** A settings object as facts: one row per field, in the schema's order. */
export function settingsFacts(
  fields: readonly SettingsField[],
  settings: Readonly<Record<string, unknown>>,
): readonly (readonly [string, string])[] {
  return fields.map((field) => {
    const value = settings[field.name];
    const text =
      value === null || value === undefined
        ? 'none'
        : Array.isArray(value)
          ? value.map((entry) => (isChoice(entry) ? choiceLabel(entry) : String(entry))).join(' → ')
          : isChoice(value)
            ? choiceLabel(value)
            : JSON.stringify(value);
    return [settingsLabel(field.name), text] as const;
  });
}
