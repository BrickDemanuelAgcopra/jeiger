/**
 * Reading the inbox automation form (TASK-332 · `INB-2`).
 *
 * The form posts flat fields; the API takes one document. This is the one
 * place the two meet, and it is pure so it can be tested without a browser.
 * A follow-up row left wholly empty is a row nobody filled in, not an error;
 * a row with only one half filled is sent as written, so the API names the
 * box that is missing.
 */

import {
  InboxAutomationWriteSchema,
  inboxAutomationProblems,
  type FieldError,
  type InboxAutomationRules,
  type InboxAutomationWrite,
} from '@jeiger/contracts';

export type AutomationFormResult =
  | { readonly ok: true; readonly settings: InboxAutomationWrite }
  | { readonly ok: false; readonly fieldErrors: readonly FieldError[] };

const text = (value: FormDataEntryValue | null): string =>
  typeof value === 'string' ? value.trim() : '';

export function readAutomationForm(
  form: FormData,
  rules: InboxAutomationRules,
): AutomationFormResult {
  const hours = form.getAll('followUpHours').map((value) => text(value));
  const bodies = form.getAll('followUpBody').map((value) => text(value));
  const followUps = hours
    .map((value, index) => ({ hours: value, body: bodies[index] ?? '' }))
    .filter((row) => row.hours.length > 0 || row.body.length > 0)
    .map((row) => ({
      // Not a whole number is sent as 0, which the limits refuse by name.
      afterHours: /^\d{1,5}$/u.test(row.hours) ? Number(row.hours) : 0,
      body: row.body,
    }));

  // The browser turns the local date and time into an instant; an empty box is "until I turn it off".
  const until = text(form.get('awayUntil'));
  const candidate = {
    instantReply: {
      enabled: form.get('instantEnabled') === 'on',
      body: text(form.get('instantBody')),
    },
    away: {
      enabled: form.get('awayEnabled') === 'on',
      body: text(form.get('awayBody')),
      until: until.length === 0 ? null : until,
    },
    followUps,
  };

  const parsed = InboxAutomationWriteSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code,
        message: issue.message,
      })),
    };
  }
  const problems = inboxAutomationProblems(parsed.data, rules);
  return problems.length > 0
    ? { ok: false, fieldErrors: problems }
    : { ok: true, settings: parsed.data };
}

/** The value a `datetime-local` box shows for an instant, in the browser's own zone. */
export function localInputValue(iso: string | null, offsetMinutes: number): string {
  if (iso === null) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return new Date(at.getTime() - offsetMinutes * 60_000).toISOString().slice(0, 16);
}
