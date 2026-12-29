'use server';

/**
 * The Quotes console's writes (P93b · `SVC-1`; P80's routes).
 *
 * Every action runs `authorise` first — same origin, CSRF, a session, and
 * `permission.inbox.manage` **at this business**, re-read from
 * `/me/businesses` — and the API asks the same question under `RolesGuard`.
 * The business and every id come from the form but are checked as UUIDs and
 * scoped by the API to the business in the path, so a forged lead id is a 404,
 * never somebody else's lead.
 *
 * ## A refusal carries its code, and the screen words it
 *
 * `ServicesRejectedError` answers `{ message, reason }` in the envelope's
 * `details`, a `@Requires('raq')` refusal answers `{ reason: <step> }`, and a
 * 5xx carries only the envelope code (PRD §12 q680). The failure returned here
 * keeps whichever it got as `code`; `details.issues` (a 400 from the service's
 * own parse) become field errors on the same controls as the schema's.
 *
 * `no_timezone` is a 503 and so arrives stripped of its reason. It is the one
 * refusal a person can fix from this screen, so `saveServiceSettings` checks
 * the listing's time zone itself before asking, and says which setting to
 * change instead of "the service is unavailable".
 *
 * ## Success navigates
 *
 * Every write lands with `revalidatePath` + `redirect` and a closed-list
 * `?done=` (`QUOTES_OUTCOMES`) — the P85e rule, because on a dynamic page
 * either alone refreshes nothing.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  APPOINTMENT_DECISIONS,
  LEAD_CREDIT_REASONS,
  LeadCreditRequestSchema,
  ServiceLeadSchema,
  type AppointmentDecision,
  type FieldError,
  type ServiceLead,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { parseQuoteForm, parseSettingsForm, SETTINGS_FIELDS } from '@/lib/quotes-form';
import { QUOTES_PERMISSION, quotesLeadPath, quotesTabPath } from '@/lib/quotes-nav';
import { LEAD_ACTION_OUTCOME, type QuotesOutcome } from '@/lib/quotes-view';
import { apiFetch, ApiError } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { businessDetail } from '@/lib/server/business';

const IdSchema = z.uuid();

const base = (businessId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/services`;

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

/** The service's `details.issues` as field errors. */
function issuesOf(details: Readonly<Record<string, unknown>> | undefined): FieldError[] {
  const list = details?.['issues'];
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { path, message } = entry as Record<string, unknown>;
    return typeof path === 'string' && typeof message === 'string'
      ? [{ path, code: 'invalid', message }]
      : [];
  });
}

/** The failure for a refused call: the reason if the module gave one, else the envelope code. */
function refused(error: unknown): ActionResult<never> {
  if (!(error instanceof ApiError)) {
    return failure('That could not be saved. Please try again.', { code: 'unavailable' });
  }
  const reason = error.envelope.details?.['reason'];
  const code = typeof reason === 'string' ? reason : error.code;
  return failure(error.envelope.message, {
    code,
    fieldErrors: [...error.fieldErrors, ...issuesOf(error.envelope.details)],
  });
}

function revalidateQuotes(businessId: string, leadId?: string): void {
  for (const segment of ['', 'nearby', 'appointments', 'performance', 'settings']) {
    revalidatePath(quotesTabPath(businessId, segment));
  }
  if (leadId !== undefined) revalidatePath(quotesLeadPath(businessId, leadId));
}

function landed(path: string, outcome: QuotesOutcome): never {
  redirect(`${path}?done=${outcome}`);
}

async function post(
  token: string,
  path: string,
  body: unknown,
  method: 'POST' | 'PUT' = 'POST',
): Promise<unknown> {
  return apiFetch<unknown>({
    method,
    path,
    body,
    accessToken: token,
    forward: await forwardedFromHeaders(),
  });
}

/* ----------------------------------------------------------------- settings */

export async function saveServiceSettings(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, QUOTES_PERMISSION);
  if (!allowed.ok) return allowed;

  const parsed = parseSettingsForm(form);
  if (!parsed.ok) return parsed.failure;

  if (parsed.data.appointments.mode === 'jeiger') {
    // Re-read, never taken from the form: it is the API's precondition.
    const detail = await businessDetail(businessId);
    if (detail.ok && detail.data.timezone === null) {
      return failure('This listing has no time zone, so its appointment windows cannot be read.', {
        code: 'no_timezone',
        fieldErrors: [
          {
            path: SETTINGS_FIELDS.mode,
            code: 'no_timezone',
            message: 'Set the listing’s time zone on Hours first.',
          },
        ],
      });
    }
  }

  try {
    await post(allowed.auth.token, `${base(businessId)}/settings`, parsed.data, 'PUT');
  } catch (error) {
    return refused(error);
  }
  revalidateQuotes(businessId);
  landed(quotesTabPath(businessId, 'settings'), 'settings');
}

/** Stop taking leads and Nearby Jobs. Never gated: a business may always stop. */
export async function pauseServiceLeads(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, QUOTES_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    await post(allowed.auth.token, `${base(businessId)}/settings/pause`, {});
  } catch (error) {
    return refused(error);
  }
  revalidateQuotes(businessId);
  landed(quotesTabPath(businessId, 'settings'), 'paused');
}

/* -------------------------------------------------------------------- leads */

export async function sendQuote(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, QUOTES_PERMISSION);
  if (!allowed.ok) return allowed;

  const leadId = field(form, 'leadId');
  if (!IdSchema.safeParse(leadId).success) {
    return failure('That lead could not be found.', { code: 'not_found' });
  }
  const parsed = parseQuoteForm(form);
  if (!parsed.ok) return parsed.failure;

  try {
    ServiceLeadSchema.parse(
      await post(
        allowed.auth.token,
        `${base(businessId)}/leads/${encodeURIComponent(leadId)}/quote`,
        parsed.data,
      ),
    );
  } catch (error) {
    return refused(error);
  }
  revalidateQuotes(businessId, leadId);
  landed(quotesLeadPath(businessId, leadId), LEAD_ACTION_OUTCOME.quote);
}

/** Decline (with an optional reason) or mark won — the two one-button moves. */
export async function moveLead(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, QUOTES_PERMISSION);
  if (!allowed.ok) return allowed;

  const leadId = field(form, 'leadId');
  const action = field(form, 'action');
  if (!IdSchema.safeParse(leadId).success) {
    return failure('That lead could not be found.', { code: 'not_found' });
  }
  if (action !== 'decline' && action !== 'won') {
    return failure('That is not something a lead can do.', { code: 'invalid_transition' });
  }

  const reason = field(form, 'reason');
  if (reason.length > 500) {
    return failure('Check the reason.', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'reason', code: 'too_big', message: 'At most 500 characters.' }],
    });
  }

  try {
    ServiceLeadSchema.parse(
      await post(
        allowed.auth.token,
        `${base(businessId)}/leads/${encodeURIComponent(leadId)}/${action}`,
        action === 'decline' && reason.length > 0 ? { reason } : {},
      ),
    );
  } catch (error) {
    return refused(error);
  }
  revalidateQuotes(businessId, leadId);
  landed(quotesLeadPath(businessId, leadId), LEAD_ACTION_OUTCOME[action]);
}

/**
 * TASK-323 · ask for an invalid sponsored lead's click back as ad credit. The
 * API decides whether it may be asked for; its refusal names the rule
 * (`details.refusal`), which the form words.
 */
export async function requestLeadCredit(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, QUOTES_PERMISSION);
  if (!allowed.ok) return allowed;

  const leadId = field(form, 'leadId');
  if (!IdSchema.safeParse(leadId).success) {
    return failure('That lead could not be found.', { code: 'not_found' });
  }
  const reason = LEAD_CREDIT_REASONS.find((value) => value === field(form, 'reason'));
  if (reason === undefined) {
    return failure('Choose what was wrong with the lead.', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'reason', code: 'required', message: 'Choose a reason.' }],
    });
  }
  const note = field(form, 'note');
  if (note.length > 500) {
    return failure('Check the note.', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'note', code: 'too_big', message: 'At most 500 characters.' }],
    });
  }

  try {
    LeadCreditRequestSchema.parse(
      await post(
        allowed.auth.token,
        `${base(businessId)}/leads/${encodeURIComponent(leadId)}/credit-request`,
        { reason, ...(note.length > 0 ? { note } : {}) },
      ),
    );
  } catch (error) {
    if (error instanceof ApiError) {
      const refusal = error.envelope.details?.['refusal'];
      if (typeof refusal === 'string') {
        return failure(error.envelope.message, { code: `credit_${refusal}` });
      }
    }
    return refused(error);
  }
  revalidateQuotes(businessId, leadId);
  landed(quotesLeadPath(businessId, leadId), 'credit');
}

/* -------------------------------------------------------------- Nearby Jobs */

export async function claimNearbyJob(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, QUOTES_PERMISSION);
  if (!allowed.ok) return allowed;

  const projectId = field(form, 'projectId');
  if (!IdSchema.safeParse(projectId).success) {
    return failure('That job could not be found.', { code: 'not_nearby' });
  }

  let lead: ServiceLead;
  try {
    lead = ServiceLeadSchema.parse(
      await post(
        allowed.auth.token,
        `${base(businessId)}/nearby-jobs/${encodeURIComponent(projectId)}/claim`,
        {},
      ),
    );
  } catch (error) {
    return refused(error);
  }
  revalidateQuotes(businessId, lead.id);
  landed(quotesLeadPath(businessId, lead.id), 'claimed');
}

/* ------------------------------------------------------------- appointments */

export async function decideAppointment(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, QUOTES_PERMISSION);
  if (!allowed.ok) return allowed;

  const appointmentId = field(form, 'appointmentId');
  const decision = field(form, 'decision');
  if (!IdSchema.safeParse(appointmentId).success) {
    return failure('That appointment could not be found.', { code: 'not_found' });
  }
  if (!(APPOINTMENT_DECISIONS as readonly string[]).includes(decision)) {
    return failure('That is not something an appointment can do.', {
      code: 'invalid_transition',
    });
  }

  try {
    await post(
      allowed.auth.token,
      `${base(businessId)}/appointments/${encodeURIComponent(appointmentId)}/decision`,
      { decision },
    );
  } catch (error) {
    return refused(error);
  }
  revalidateQuotes(businessId);
  landed(quotesTabPath(businessId, 'appointments'), decision as AppointmentDecision);
}
