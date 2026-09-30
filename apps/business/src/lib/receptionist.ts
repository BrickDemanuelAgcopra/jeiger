/**
 * The AI Receptionist console, as pure vocabulary (P99c · `AIP-1`; feature map
 * §23 "Enable & configure"; the API is P99a's, ADR-133).
 *
 * No `server-only`: the pages, the actions and the unit test all read it. The
 * settings reader produces exactly what `ReceptionistSettingsWriteSchema`
 * accepts and is tested against that schema (P85f: a form and a reader that
 * disagree lose an answer silently).
 *
 * ## Only the main language's greeting is ever spoken
 *
 * The call greets in the main language and, after a keypad choice, says "How
 * can I help?" in the chosen one (`receptionistOpening`), so a greeting stored
 * for any other language is never heard (PRD §12 q902). The form therefore
 * edits **one** greeting — the main language's — and carries every other
 * stored greeting back unchanged while its language is still spoken (the P90e
 * rule: a save never rewrites what the form cannot show), dropping one whose
 * language was removed, which the write would refuse.
 *
 * ## Switching on is a button, switching off is another route
 *
 * `PUT …/receptionist` carries `@Requires('receptionist')` whatever it says,
 * while `POST …/disable` is never gated (ADR-089 §2). So the form never edits
 * `enabled`: its **Save** keeps what the API has, its **Save and switch on**
 * sets it, and switching off is its own form over `disable` — a lapsed add-on
 * must still be able to stop the calls.
 *
 * ## A row the editor added is a row until it is removed
 *
 * FAQ entries and lead questions are grids whose rows the person adds and
 * removes (P98b's rule): values in uncontrolled inputs named by index, the
 * count as a hidden field. A row left wholly empty is no answer and is
 * skipped, so the reader keeps a table from each submitted index back to its
 * control, and a refusal about `faq.2.answer` lands on the box that was typed.
 */

import {
  IsoDateTimeSchema,
  RECEPTIONIST_OUTCOMES,
  ReceptionistSettingsWriteSchema,
  type FieldError,
  type PermissionKey,
  type ReceptionistAnalytics,
  type ReceptionistCallSummary,
  type ReceptionistGreeting,
  type ReceptionistOutcome,
  type ReceptionistSettingsWrite,
} from '@jeiger/contracts';

import { failure, type ActionFailure } from '@/actions/action-result';

/* ------------------------------------------------------------------ tabs */

/** The section's root segment under `/b/:businessId/`. */
export const RECEPTIONIST_SEGMENT = 'receptionist';

/** What every `/businesses/:id/receptionist` route asks (P99a). */
export const RECEPTIONIST_PERMISSION = 'permission.reservation.manage' satisfies PermissionKey;

export interface ReceptionistTab {
  /** The path under `receptionist/`; empty is the settings. */
  readonly segment: string;
  readonly messageKey: string;
}

/**
 * The section's link row. Every route behind it asks the one permission, so
 * one node and three tabs (P98b). "Calls" is the name the seeded
 * `business.receptionist_message` copy sends the owner to.
 */
export const RECEPTIONIST_TABS: readonly ReceptionistTab[] = [
  { segment: '', messageKey: 'receptionist.tabs.settings' },
  { segment: 'calls', messageKey: 'receptionist.tabs.calls' },
  { segment: 'analytics', messageKey: 'receptionist.tabs.analytics' },
];

export function receptionistPath(businessId: string, rest = ''): string {
  const suffix = rest.length === 0 ? '' : `/${rest}`;
  return `/b/${encodeURIComponent(businessId)}/${RECEPTIONIST_SEGMENT}${suffix}`;
}

export function callPath(businessId: string, callId: string): string {
  return receptionistPath(businessId, `calls/${encodeURIComponent(callId)}`);
}

/* -------------------------------------------------------------- settings */

/** The settings form's control names. */
export const SETTINGS_FIELDS = {
  intent: 'intent',
  mode: 'mode',
  agentName: 'agentName',
  voice: 'voice',
  locale: 'locale',
  languages: 'languages',
  greeting: 'greeting',
  faqCount: 'faqCount',
  faqQuestion: (index: number): string => `faq.${String(index)}.question`,
  faqAnswer: (index: number): string => `faq.${String(index)}.answer`,
  leadCount: 'leadCount',
  leadQuestion: (index: number): string => `leadQuestions.${String(index)}`,
  transferNumber: 'transferNumber',
  recording: 'recording',
  appointmentUrl: 'appointmentUrl',
} as const;

/** The two submit buttons: keep the switch where the API has it, or turn it on. */
export const SETTINGS_INTENTS = ['save', 'switch_on'] as const;
export type SettingsIntent = (typeof SETTINGS_INTENTS)[number];

/** Which control each submitted row came from, so an error lands where it was typed. */
export interface SettingsControls {
  readonly faq: readonly number[];
  readonly lead: readonly number[];
}

export type SettingsParse =
  | {
      readonly ok: true;
      readonly data: ReceptionistSettingsWrite;
      readonly controls: SettingsControls;
    }
  | { readonly ok: false; readonly failure: ActionFailure };

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function count(form: FormData, name: string, ceiling: number): number {
  const value = Number.parseInt(text(form, name), 10);
  return Number.isInteger(value) && value > 0 ? Math.min(value, ceiling) : 0;
}

/**
 * The greetings a save sends: the main language's box (empty is "use the
 * platform's"), then every other stored greeting whose language is still
 * spoken, unchanged. Case-insensitive, as the schema compares tags.
 */
export function greetingsFor(
  stored: readonly ReceptionistGreeting[],
  locale: string,
  languages: readonly string[],
  mainText: string,
): ReceptionistGreeting[] {
  const main = locale.toLowerCase();
  const others = new Set(languages.map((tag) => tag.toLowerCase()));
  others.delete(main);
  const kept = stored.filter((greeting) => others.has(greeting.locale.toLowerCase()));
  const trimmed = mainText.trim();
  return trimmed.length === 0 ? kept : [{ locale, text: trimmed }, ...kept];
}

/** The stored greeting the main-language box opens with, or `''`. */
export function mainGreetingOf(settings: ReceptionistSettingsWrite): string {
  const main = settings.locale.toLowerCase();
  return settings.greetings.find((greeting) => greeting.locale.toLowerCase() === main)?.text ?? '';
}

/**
 * Read the settings form. `stored` is what the API has **now** — the action
 * re-reads it, so `enabled` and the greetings the form does not show come from
 * the server and never from a hidden field a hand-edited form could change.
 */
export function parseReceptionistSettingsForm(
  form: FormData,
  stored: ReceptionistSettingsWrite,
): SettingsParse {
  const intent = text(form, SETTINGS_FIELDS.intent);
  const locale = text(form, SETTINGS_FIELDS.locale);
  const languages = [
    ...new Set(
      form
        .getAll(SETTINGS_FIELDS.languages)
        .flatMap((value) => (typeof value === 'string' && value.trim().length > 0 ? [value] : []))
        .filter((tag) => tag.toLowerCase() !== locale.toLowerCase()),
    ),
  ];

  const faq: { question: string; answer: string }[] = [];
  const faqControls: number[] = [];
  for (let index = 0; index < count(form, SETTINGS_FIELDS.faqCount, 200); index += 1) {
    const question = text(form, SETTINGS_FIELDS.faqQuestion(index));
    const answer = text(form, SETTINGS_FIELDS.faqAnswer(index));
    if (question.length === 0 && answer.length === 0) continue;
    faq.push({ question, answer });
    faqControls.push(index);
  }

  const leadQuestions: string[] = [];
  const leadControls: number[] = [];
  for (let index = 0; index < count(form, SETTINGS_FIELDS.leadCount, 50); index += 1) {
    const question = text(form, SETTINGS_FIELDS.leadQuestion(index));
    if (question.length === 0) continue;
    leadQuestions.push(question);
    leadControls.push(index);
  }

  const transfer = text(form, SETTINGS_FIELDS.transferNumber).replaceAll(/[\s().-]/gu, '');
  const appointment = text(form, SETTINGS_FIELDS.appointmentUrl);
  const candidate = {
    enabled: intent === 'switch_on' ? true : stored.enabled,
    mode: text(form, SETTINGS_FIELDS.mode),
    agentName: text(form, SETTINGS_FIELDS.agentName),
    voice: text(form, SETTINGS_FIELDS.voice),
    locale,
    languages,
    greetings: greetingsFor(
      stored.greetings,
      locale,
      languages,
      text(form, SETTINGS_FIELDS.greeting),
    ),
    faq,
    leadQuestions,
    transferNumber: transfer.length === 0 ? null : transfer,
    recording: form.get(SETTINGS_FIELDS.recording) === 'on',
    appointmentUrl: appointment.length === 0 ? null : appointment,
  };
  const controls = { faq: faqControls, lead: leadControls };

  const parsed = ReceptionistSettingsWriteSchema.safeParse(candidate);
  if (parsed.success) return { ok: true, data: parsed.data, controls };
  return {
    ok: false,
    failure: failure('Check the highlighted fields.', {
      code: 'validation_failed',
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: controlPathOf(issue.path.map(String).join('.'), controls),
        code: issue.code,
        message: issue.message,
      })),
    }),
  };
}

/**
 * A write's field path (the schema's or the API's `details.field`) as the name
 * of the control that holds it: a greeting is the one greeting box, a language
 * the language group, a FAQ or lead row the row that was typed.
 */
export function controlPathOf(path: string, controls: SettingsControls): string {
  const [head, index, ...rest] = path.split('.');
  if (head === 'greetings') return SETTINGS_FIELDS.greeting;
  if (head === 'languages') return SETTINGS_FIELDS.languages;
  const position = Number.parseInt(index ?? '', 10);
  if (head === 'faq' && Number.isInteger(position)) {
    const control = controls.faq[position] ?? position;
    return rest[0] === 'question'
      ? SETTINGS_FIELDS.faqQuestion(control)
      : SETTINGS_FIELDS.faqAnswer(control);
  }
  if (head === 'leadQuestions' && Number.isInteger(position)) {
    return SETTINGS_FIELDS.leadQuestion(controls.lead[position] ?? position);
  }
  return path;
}

/** A module refusal's `details.field` (P99a's `ReceptionistRejectedError`) as a field error. */
export function receptionistFieldErrorsOf(
  details: Readonly<Record<string, unknown>> | undefined,
  message: string,
  controls: SettingsControls,
): FieldError[] {
  const field = details?.['field'];
  if (typeof field !== 'string' || field.length === 0) return [];
  return [{ path: controlPathOf(field, controls), code: 'invalid', message }];
}

/**
 * A refusal of the two gated writes (saving, buying a number), worded by the
 * `can()` step that refused — never by a plan's name (P72) — because
 * `@Requires` answers every step with one generic sentence. `not_eligible` is
 * the service's own refusal after the route's (the owner's plan, q868).
 * `null` for anything else: the API's own message is the better sentence.
 */
export function receptionistRefusalOf(status: number, reason: string | undefined): string | null {
  if (status !== 403 || reason === undefined) return null;
  if (reason === 'plan' || reason === 'quota' || reason === 'not_eligible') {
    return (
      'The owner’s plan does not include the AI Receptionist add-on, so it cannot be switched on, ' +
      'reconfigured or given a number. Nothing was changed. Switching it off, reading calls and ' +
      'blocking callers still work.'
    );
  }
  if (reason === 'flag') {
    return 'The AI receptionist is not open on this platform yet. Nothing was changed.';
  }
  if (reason === 'geo' || reason === 'mode' || reason === 'role') {
    return 'The AI receptionist is not available for this business. Nothing was changed.';
  }
  return null;
}

/* ------------------------------------------------------------- call log */

export interface CallQuery {
  readonly outcome?: ReceptionistOutcome;
  readonly before?: string;
}

function isOutcome(value: unknown): value is ReceptionistOutcome {
  return typeof value === 'string' && (RECEPTIONIST_OUTCOMES as readonly string[]).includes(value);
}

/** The call log's address bar, narrowed to what the API accepts; anything else is no filter. */
export function callQueryOf(
  query: Readonly<Record<string, string | string[] | undefined>>,
): CallQuery {
  const outcome = query['outcome'];
  const before = query['before'];
  return {
    ...(isOutcome(outcome) ? { outcome } : {}),
    ...(typeof before === 'string' && IsoDateTimeSchema.safeParse(before).success
      ? { before }
      : {}),
  };
}

export function callListHref(
  businessId: string,
  query: {
    readonly outcome?: ReceptionistOutcome | undefined;
    readonly before?: string | undefined;
  },
): string {
  const search = new URLSearchParams();
  if (query.outcome !== undefined) search.set('outcome', query.outcome);
  if (query.before !== undefined) search.set('before', query.before);
  const suffix = search.toString();
  return `${receptionistPath(businessId, 'calls')}${suffix.length === 0 ? '' : `?${suffix}`}`;
}

/**
 * Which caller control a call may carry. The API blocks by the caller's blind
 * index, which exists exactly when the number does — a withheld number has
 * none and retention erases both together — so no number, no control
 * (`caller_unknown` would be the answer).
 */
export function callerControlFor(
  call: Pick<ReceptionistCallSummary, 'callerNumber' | 'blocked'>,
): 'block' | 'unblock' | null {
  if (call.callerNumber === null) return null;
  return call.blocked ? 'unblock' : 'block';
}

/** A `tel:` link for a stored E.164 number, or `null` for anything else. */
export function telHref(number: string | null): string | null {
  return number !== null && /^\+[1-9]\d{1,14}$/u.test(number) ? `tel:${number}` : null;
}

/* ------------------------------------------------------------ analytics */

export const ANALYTICS_RANGES = [7, 30, 90] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

/** `?days=` narrowed to the three ranges the page offers; anything else is the API's default, 30. */
export function analyticsRangeOf(raw: unknown): AnalyticsRange {
  const value = typeof raw === 'string' ? Number.parseInt(raw, 10) : Number.NaN;
  return (ANALYTICS_RANGES as readonly number[]).includes(value) ? (value as AnalyticsRange) : 30;
}

export interface OutcomeRow {
  readonly outcome: ReceptionistOutcome;
  readonly calls: number;
  /** Of every call in the range; `null` when there were none — a dash, never 0 %. */
  readonly share: number | null;
}

/** One row per outcome, in the catalogue's order, every outcome present. */
export function outcomeRows(analytics: ReceptionistAnalytics): OutcomeRow[] {
  return RECEPTIONIST_OUTCOMES.map((outcome) => {
    const calls = analytics.byOutcome[outcome] ?? 0;
    return { outcome, calls, share: analytics.calls === 0 ? null : calls / analytics.calls };
  });
}
