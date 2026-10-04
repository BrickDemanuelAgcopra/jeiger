/**
 * Dating ▸ Bee/Experiments — the pure half (TASK-105d · `DATE-7`; feature map
 * §15 "AI assistant console, questionnaire CMS, cohort manager, geo flag";
 * ADR-161 §4).
 *
 * The questionnaire's controls come from the contracts' transition table
 * (`beeQuestionTransition`, which `BeeAdminService` asks under its lock); the
 * editor's text formats round-trip through the contracts' write schema; and
 * the readiness sentence names the first missing piece in the order an
 * operator would fix it (the P104c rule). Swept by
 * `test/unit/bee-consoles.test.ts`.
 *
 * Pure: no `server-only`.
 */

import {
  BEE_QUESTION_ACTIONS,
  beeQuestionTransition,
  type AdminBeeOverview,
  type BeeOption,
  type BeeQuestion,
  type BeeQuestionAction,
  type BeeQuestionState,
  type Experiment,
} from '@jeiger/contracts';

export const BEE_CONSOLE_PATH = '/dating/bee-experiments';
export const BEE_QUESTIONS_PATH = `${BEE_CONSOLE_PATH}/questions`;

export function beeQuestionPath(key: string): string {
  return `${BEE_QUESTIONS_PATH}/${encodeURIComponent(key)}`;
}

/* ------------------------------------------------------------ questionnaire */

/** The languages the editor draws boxes for — the ones the consumer apps ship. */
export const BEE_EDITOR_LOCALES = ['en', 'es'] as const;
export type BeeEditorLocale = (typeof BEE_EDITOR_LOCALES)[number];

export const BEE_LOCALE_LABELS: Readonly<Record<BeeEditorLocale, string>> = {
  en: 'English',
  es: 'Spanish',
};

export const BEE_KIND_LABELS = {
  single: 'One choice',
  multi: 'Several choices',
  scale: 'A scale of 1–5',
} as const;

export const BEE_QUESTION_ACTION_LABELS: Readonly<
  Record<BeeQuestionAction, { readonly label: string; readonly effect: string }>
> = {
  publish: {
    label: 'Publish',
    effect: 'Asked from now on. Its kind and every option become permanent.',
  },
  retire: {
    label: 'Retire',
    effect: 'No longer asked or counted. The answers stay with the people who gave them.',
  },
};

export function beeQuestionActionsFor(state: BeeQuestionState): readonly BeeQuestionAction[] {
  return BEE_QUESTION_ACTIONS.filter(
    (action) => beeQuestionTransition(state, action) !== undefined,
  );
}

/** A draft changes anything; a live question keeps its kind and options; a retired one is read-only. */
export function beeQuestionEditable(state: BeeQuestionState): boolean {
  return state !== 'retired';
}

export function beeQuestionDeletable(state: BeeQuestionState): boolean {
  return state === 'draft';
}

/** Locales the editor has no box for, carried through an edit untouched. */
export interface BeeExtraLocales {
  readonly prompt: Readonly<Record<string, string>>;
  readonly options: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

const isEditorLocale = (locale: string): boolean =>
  (BEE_EDITOR_LOCALES as readonly string[]).includes(locale);

function extraEntries(labels: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(labels).filter(([locale]) => !isEditorLocale(locale)));
}

export function extraLocalesOf(question: Pick<BeeQuestion, 'prompt' | 'options'>): BeeExtraLocales {
  const options: Record<string, Record<string, string>> = {};
  for (const option of question.options) {
    const extra = extraEntries(option.labels);
    if (Object.keys(extra).length > 0) options[option.key] = extra;
  }
  return { prompt: extraEntries(question.prompt), options };
}

export const NO_EXTRA_LOCALES: BeeExtraLocales = { prompt: {}, options: {} };

/** The extras' hidden field, read back; anything unreadable is "none". */
export function extraLocalesFromField(value: unknown): BeeExtraLocales {
  if (typeof value !== 'string' || value.length === 0) return NO_EXTRA_LOCALES;
  try {
    const parsed = JSON.parse(value) as Partial<BeeExtraLocales>;
    return {
      prompt: stringRecord(parsed.prompt),
      options: Object.fromEntries(
        Object.entries(
          typeof parsed.options === 'object' && parsed.options !== null ? parsed.options : {},
        ).map(([key, labels]) => [key, stringRecord(labels)]),
      ),
    };
  } catch {
    return NO_EXTRA_LOCALES;
  }
}

function stringRecord(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

/** The option list as the editor's textarea shows it: `key | English | Spanish`, one per line. */
export function optionsText(options: readonly BeeOption[]): string {
  return options
    .map((option) =>
      [option.key, ...BEE_EDITOR_LOCALES.map((locale) => option.labels[locale] ?? '')]
        .join(' | ')
        .replace(/(?: \| )+$/u, ''),
    )
    .join('\n');
}

/** The textarea back as options; blank lines are skipped, the extras merged back by key. */
export function optionsFromText(text: string, extras: BeeExtraLocales): BeeOption[] {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const [key = '', ...labels] = line.split('|').map((part) => part.trim());
      const own = Object.fromEntries(
        BEE_EDITOR_LOCALES.flatMap((locale, index) => {
          const label = labels[index] ?? '';
          return label.length === 0 ? [] : [[locale, label]];
        }),
      );
      return { key, labels: { ...extras.options[key], ...own } };
    });
}

/** The prompt boxes back as a localized prompt, the extras merged back. */
export function promptFrom(
  boxes: Readonly<Partial<Record<BeeEditorLocale, string>>>,
  extras: BeeExtraLocales,
): Record<string, string> {
  const own = Object.fromEntries(
    BEE_EDITOR_LOCALES.flatMap((locale) => {
      const value = boxes[locale]?.trim() ?? '';
      return value.length === 0 ? [] : [[locale, value]];
    }),
  );
  return { ...extras.prompt, ...own };
}

/**
 * Where a refusal lands on the editor. The textarea is one control for the
 * whole option list, so `options.2.labels.en` becomes `options`, prefixed
 * with the line it came from; a prompt in a language with no box lands on the
 * form as a whole.
 */
export function questionErrorTarget(
  path: string,
  message: string,
): { readonly path: string; readonly message: string } {
  const option = /^options\.(\d+)(?:\.(.+))?$/u.exec(path);
  if (option !== null) {
    const line = Number(option[1]) + 1;
    const where = option[2] === undefined ? '' : ` (${option[2]})`;
    return { path: 'options', message: `Line ${line}${where}: ${message}` };
  }
  return { path, message };
}

/* ------------------------------------------------------------------ cohort */

/** Ids pasted one per line, or separated by commas or spaces; duplicates dropped. */
export function userIdsFromText(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,;]+/u)
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  ];
}

/** ISO codes as typed: separated by commas or spaces, upper-cased. Duplicates are kept for the schema to name. */
export function countriesFromText(text: string): string[] {
  return text
    .split(/[\s,;]+/u)
    .map((code) => code.trim().toUpperCase())
    .filter((code) => code.length > 0);
}

/* --------------------------------------------------------------- readiness */

export type BeeReadiness =
  | { readonly ready: true; readonly sentence: string }
  | { readonly ready: false; readonly sentence: string };

/**
 * Whether anybody can be proposed a date by Bee right now, and if not the
 * first thing to fix — in fix order: the flag, the invite list, the
 * experiment, the questionnaire. `experiments` is `undefined` when the
 * experiments could not be read (the viewer may not hold
 * `permission.flag.read`), which is said rather than guessed.
 */
export function beeReadiness(
  overview: Pick<AdminBeeOverview, 'flag' | 'questions'>,
  experiments: readonly Experiment[] | undefined,
): BeeReadiness {
  const { flag } = overview;
  if (flag.state === 'disabled') {
    return {
      ready: false,
      sentence:
        'Nobody is in the pilot: bee_pilot is disabled. Set it to beta (an invite list) at System ▸ Feature Flags.',
    };
  }
  if (flag.state === 'beta' && flag.cohortSize === 0) {
    return {
      ready: false,
      sentence:
        'Nobody is in the pilot: bee_pilot is in beta and nobody is invited. Invite people below.',
    };
  }
  if (experiments === undefined) {
    return {
      ready: false,
      sentence:
        'Whether anybody is offered Bee depends on the bee_pilot experiment, which could not be read here (it needs permission.flag.read).',
    };
  }
  const running = experiments.find(
    (experiment) => experiment.surface === 'bee_pilot' && experiment.state === 'running',
  );
  if (running === undefined) {
    const paused = experiments.some(
      (experiment) => experiment.surface === 'bee_pilot' && experiment.state === 'paused',
    );
    return {
      ready: false,
      sentence: paused
        ? 'Nobody is offered Bee: the bee_pilot experiment is paused, so everybody the flag admits sees the People deck. Resume it at System ▸ Experiments.'
        : 'Nobody is offered Bee: no experiment is running on bee_pilot, so everybody the flag admits sees the People deck (PRD §12 q1083). Start one at System ▸ Experiments.',
    };
  }
  const beeShare = running.variants.find((variant) => variant.key === 'bee')?.weightBps ?? 0;
  if (beeShare === 0 || running.trafficPct === 0) {
    return {
      ready: false,
      sentence: `Nobody is offered Bee: ${running.key} gives the bee arm ${beeShare === 0 ? 'no share' : 'no traffic'}.`,
    };
  }
  if (overview.questions.live === 0) {
    return {
      ready: false,
      sentence:
        'People are offered Bee, but no question is live, so nobody can finish the questionnaire and nobody is proposed. Publish questions below.',
    };
  }
  return {
    ready: true,
    sentence: `Bee is open: ${running.key} is running and ${overview.questions.live} question${overview.questions.live === 1 ? ' is' : 's are'} live.`,
  };
}

/** The outcomes a questionnaire redirect lands with (`?done=`). */
export const BEE_OUTCOMES = ['created', 'published', 'retired', 'deleted'] as const;
export type BeeOutcome = (typeof BEE_OUTCOMES)[number];

export const BEE_OUTCOME_COPY: Readonly<Record<BeeOutcome, string>> = {
  created: 'Saved as a draft. Nobody is asked a draft.',
  published: 'Published. It is asked from now on.',
  retired: 'Retired. It is no longer asked or counted.',
  deleted: 'The draft was deleted.',
};

export const OUTCOME_OF_QUESTION_ACTION: Readonly<Record<BeeQuestionAction, BeeOutcome>> = {
  publish: 'published',
  retire: 'retired',
};

export function beeOutcomeOf(value: unknown): BeeOutcome | undefined {
  return BEE_OUTCOMES.find((outcome) => outcome === value);
}
