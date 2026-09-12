'use server';

/**
 * The hours engine's writes (`BIZ-1`, feature map §7).
 *
 * ## Four different things, and they are genuinely different
 *
 * - **Weekly hours** are the shop's normal week. Replaced whole, because a
 *   partial write would need a convention for "Monday is unchanged" that a grid
 *   editor cannot express.
 * - **Special hours** are a dated override — one row per date, upserted.
 * - **A holiday template** is a set of dated rows an administrator maintains,
 *   adopted by id. Feature map §7's "holiday templates".
 * - **A closure** is a *request*: it changes nothing about whether the listing
 *   is open until an operator approves it. That is the whole content of §7's
 *   approve step, and a dashboard that showed the shop as closed the moment the
 *   form was submitted would be lying to its own owner.
 *
 * ## The reopen request does not reopen anything
 *
 * `TASK-033` added §7's missing half. The closure stays `approved` — the hours
 * engine reads that as "shut right now" — and a timestamp records that somebody
 * asked. `decideClosure('reopened')` is still the only thing that reopens a
 * shop.
 */

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { apiFailure } from '@/lib/server/api-failure';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { ClosureRequestSchema, DatedHoursFormSchema, parseWeeklyHours } from '@/lib/hours-form';

const EDIT = 'permission.business.edit';

export async function saveWeeklyHoursAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const parsed = parseWeeklyHours(form);
  if (!parsed.ok) return parsed.failure;

  try {
    await apiFetch({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/hours`,
      body: { hours: parsed.hours },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });

    // Sent separately because it is a different route and a different
    // decision: a shop can move its opening times without moving country.
    if (form.has('timezone')) {
      const timezone = String(form.get('timezone') ?? '').trim();
      await apiFetch({
        method: 'PUT',
        path: `/businesses/${encodeURIComponent(businessId)}/hours/timezone`,
        body: { timezone: timezone.length === 0 ? null : timezone },
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      });
    }
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'hours'));
  revalidatePath(businessPath(businessId));
  return success({ saved: true });
}

export async function saveSpecialHoursAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const closed = form.get('closed') === 'on' || form.get('closed') === 'true';
  const parsed = DatedHoursFormSchema.safeParse({
    date: String(form.get('date') ?? ''),
    closed,
    // A closed date carries no intervals — the API refuses the pair, because
    // "closed on the 25th" and "open 10–14 on the 25th" are different
    // decisions and a row holding both is a bug in whatever wrote it.
    intervals: closed
      ? []
      : [{ opens: String(form.get('opens') ?? ''), closes: String(form.get('closes') ?? '') }],
    label: emptyToNull(String(form.get('label') ?? '')),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That date could not be saved.');

  try {
    await apiFetch({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/hours/special`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'hours'));
  return success({ saved: true });
}

export async function removeSpecialHoursAction(form: FormData): Promise<void> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return;

  const date = String(form.get('date') ?? '');
  try {
    await apiFetch({
      method: 'DELETE',
      path: `/businesses/${encodeURIComponent(businessId)}/hours/special/${encodeURIComponent(date)}`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch {
    // The end state asked for is "that date has no override", which is where a
    // 404 already leaves it.
  }

  revalidatePath(businessPath(businessId, 'hours'));
}

export async function adoptHolidayTemplateAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const templateId = String(form.get('templateId') ?? '').trim();

  try {
    await apiFetch({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/hours/holiday-template`,
      // Null drops the template, which is what the "None" option means.
      body: { templateId: templateId.length === 0 ? null : templateId },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'hours'));
  return success({ saved: true });
}

export async function requestClosureAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const kind = String(form.get('kind') ?? '');
  const parsed = ClosureRequestSchema.safeParse({
    kind,
    startsOn: String(form.get('startsOn') ?? ''),
    // A permanent closure has no end date, and the API refuses one that
    // carries one — so the form's field is ignored rather than sent and
    // rejected.
    endsOn: kind === 'permanent' ? null : emptyToNull(String(form.get('endsOn') ?? '')),
    reason: emptyToNull(String(form.get('reason') ?? '')),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That closure could not be requested.');

  try {
    await apiFetch({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/closures`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'hours'));
  return success({ saved: true });
}

/** §7's "request … reopen" (`TASK-033`). The shop stays shut until a decision. */
export async function requestReopenAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const closureId = String(form.get('closureId') ?? '');

  try {
    await apiFetch({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/closures/${encodeURIComponent(closureId)}/reopen-request`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'hours'));
  return success({ saved: true });
}

const ClosureKindSchema = z.enum(['temporary', 'permanent']);
export type ClosureKind = z.infer<typeof ClosureKindSchema>;

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}
