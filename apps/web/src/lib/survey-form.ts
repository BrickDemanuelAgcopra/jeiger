/**
 * Turning the survey form into the answer the API takes, and back
 * (`REV-3`, P85d's `GuestSurveyAnswer`).
 *
 * ## Why this is a module of its own
 *
 * Three things have to agree about a survey: the control names the form
 * renders, the reader that turns a `FormData` into an answer, and the
 * `field` paths the API's own refusals come back on
 * (`ratings.<aspect>`, `nps`, `answers.<questionId>` — `validateSurveyAnswer`
 * writes them). If the form and the reader disagreed, a guest's rating would
 * vanish silently; if the reader and the error map disagreed, a refusal would
 * render under the wrong control or nowhere. One module, three exports, and a
 * unit test over all three.
 *
 * No `server-only` here, deliberately: the Client Component that draws the
 * controls imports the same names the Server Action reads them by. That is the
 * whole point.
 */

import {
  GuestSurveyAnswerSchema,
  validateSurveyAnswer,
  type GuestSurveyAnswer,
  type GuestSurveyTemplate,
  type SurveyAspect,
  type SurveyFieldError,
} from '@jeiger/contracts';

/** The control that rates one aspect of the visit. */
export function aspectField(aspect: SurveyAspect): string {
  return `ratings.${aspect}`;
}

/** The control that answers one of the template's own questions. */
export function questionField(questionId: string): string {
  return `answers.${questionId}`;
}

export const NPS_FIELD = 'nps';
export const COMMENT_FIELD = 'comment';

export type SurveyRead =
  | { readonly ok: true; readonly answer: GuestSurveyAnswer }
  | { readonly ok: false; readonly fieldErrors: readonly SurveyFieldError[] };

/**
 * The answer a guest gave, checked against the survey they were actually
 * shown.
 *
 * **Only what the template asked is read at all.** A `ratings.food` in the
 * body of a request for a survey that did not ask about food is an `unknown`
 * field error from the API, and building one here from a stray form field
 * would turn a harmless extra input into a 400 the guest cannot fix. So the
 * template drives the read, not the form.
 *
 * An empty control is **no answer**, not a zero. `nps` is nullable for exactly
 * that reason and an aspect simply stays out of the record: a guest who rated
 * the food and skipped the drinks has said one thing, and recording the other
 * as a score would be inventing an opinion.
 */
export function readSurveyAnswer(form: FormData, template: GuestSurveyTemplate): SurveyRead {
  const ratings: Partial<Record<SurveyAspect, number>> = {};
  for (const aspect of template.aspects) {
    const value = numberField(form, aspectField(aspect));
    if (value !== undefined) ratings[aspect] = value;
  }

  const nps = template.askNps ? numberField(form, NPS_FIELD) : undefined;

  const answers = template.questions.flatMap((question) => {
    const raw = textField(form, questionField(question.id));
    if (raw === undefined) return [];
    if (question.kind === 'rating') {
      const value = Number(raw);
      // A rating that is not a number is sent as the text it was, so the API
      // answers `wrong_kind` on the right field rather than this dropping it
      // and the question reading as unanswered.
      return [{ questionId: question.id, value: Number.isInteger(value) ? value : raw }];
    }
    return [{ questionId: question.id, value: raw }];
  });

  const comment = textField(form, COMMENT_FIELD);

  const parsed = GuestSurveyAnswerSchema.safeParse({
    ratings,
    nps: nps ?? null,
    answers,
    comment: comment ?? null,
  });
  if (!parsed.success) {
    return {
      ok: false,
      fieldErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.map(String).join('.'),
        code: 'out_of_range' as const,
        message: issue.message,
      })),
    };
  }

  // The same rule the API applies, applied here so a guest is told before a
  // round trip. The API applies it again, and that is the one that decides.
  const errors = validateSurveyAnswer(template, parsed.data);
  return errors.length > 0 ? { ok: false, fieldErrors: errors } : { ok: true, answer: parsed.data };
}

/**
 * The API's structured 400, as errors bound to controls.
 *
 * `details.fieldErrors` is what `validateSurveyAnswer` produced on the server;
 * `details.field` is the single path a schema rejection names. Anything else
 * is not a per-field refusal and stays the form's one message.
 */
export function surveyFieldErrors(
  details: Readonly<Record<string, unknown>> | undefined,
): readonly SurveyFieldError[] | undefined {
  const many = details?.['fieldErrors'];
  if (Array.isArray(many)) {
    const mapped = many.flatMap((entry) =>
      isFieldError(entry) ? [{ field: entry.field, code: entry.code, message: entry.message }] : [],
    );
    return mapped.length === 0 ? undefined : mapped;
  }

  const one = details?.['field'];
  if (typeof one === 'string' && one.length > 0) {
    return [{ field: one, code: 'out_of_range', message: 'Check this answer.' }];
  }
  return undefined;
}

function isFieldError(value: unknown): value is SurveyFieldError {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry['field'] === 'string' && typeof entry['message'] === 'string';
}

function textField(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function numberField(form: FormData, name: string): number | undefined {
  const raw = textField(form, name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) ? value : undefined;
}
