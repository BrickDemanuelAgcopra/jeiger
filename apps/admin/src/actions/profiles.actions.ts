'use server';

/**
 * The Field Catalog's writes (`PROF-3`, feature map §2, §40 Profiles).
 *
 * One action, because there is one route: `PATCH /admin/profile-fields/:id`.
 * The catalogue is **closed** — a field cannot be added or removed from here,
 * and `ProfileFieldUpdateSchema` has neither `key` nor `type` in it — because
 * `profile_field_values.value_json` is shaped by the field's type. Changing the
 * type would reinterpret every answer already given and changing the key would
 * orphan them, so both are a migration rather than an edit.
 *
 * ## `regionRules` is the one field that changes what a form *demands*
 *
 * `requiredIn: ['CA']` on `opening_moves` is `PROF-3`'s Canada rule, and
 * `hiddenIn`/`visibleOnlyIn` decide whether a field is offered at all. The
 * schema refuses a country that is both hidden and the only place shown, which
 * is the contradiction an operator actually types — so it is parsed here and
 * the message names the country rather than arriving as a 422.
 *
 * ## `maxSelections` is the limit `TAX-2` states
 *
 * Two interests, three prompts, three photo prompts, ten opening moves. They
 * live on the row rather than in code, so this action is how they change — and
 * the seed test in `apps/api` asserts the shipped four, which is what makes a
 * change here visible as a change rather than as a drift.
 */

import { revalidatePath } from 'next/cache';
import { ProfileFieldUpdateSchema } from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

export interface ProfileFieldWriteResult {
  readonly id: string;
  readonly key: string;
  readonly label: string;
}

export async function updateProfileFieldAction(
  _previous: ActionResult<ProfileFieldWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<ProfileFieldWriteResult>> {
  const guard = await authorise(form, 'permission.catalog.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That field could not be identified.');

  const parsed = ProfileFieldUpdateSchema.safeParse({
    label: text(form, 'label'),
    section: text(form, 'section'),
    required: form.get('required') !== null,
    filterable: form.get('filterable') !== null,
    premium: form.get('premium') !== null,
    recSignal: form.get('recSignal') !== null,
    visibilityDefault: text(form, 'visibilityDefault'),
    // An empty box means "no cap the platform states", which is `null` — not
    // "leave it alone". A field whose limit an operator clears has to actually
    // lose it, or the control does nothing and they try again.
    maxSelections: text(form, 'maxSelections') === undefined ? null : number(form, 'maxSelections'),
    unit: text(form, 'unit') ?? null,
    position: number(form, 'position'),
    status: text(form, 'status'),
    regionRules: {
      hiddenIn: countries(form, 'hiddenIn'),
      visibleOnlyIn: countries(form, 'visibleOnlyIn'),
      requiredIn: countries(form, 'requiredIn'),
    },
  });
  if (!parsed.success) return fromZod(parsed.error, 'That field could not be saved.');

  try {
    const updated = await apiFetch<ProfileFieldWriteResult>({
      method: 'PATCH',
      path: `/admin/profile-fields/${encodeURIComponent(id)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath('/profiles/field-catalog');
    return success(updated);
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
    }
    return failure('That field could not be saved.');
  }
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function number(form: FormData, name: string): number | undefined {
  const value = text(form, name);
  return value === undefined ? undefined : Number(value);
}

/**
 * A comma-separated country list, upper-cased.
 *
 * `CountryCodeSchema` is case-sensitive and an operator types `gb`. Upper-casing
 * here rather than refusing is the right trade: the alternative is a validation
 * error about capitalisation, which teaches nobody anything.
 */
function countries(form: FormData, name: string): string[] {
  const value = text(form, name);
  if (value === undefined) return [];
  return value
    .split(',')
    .map((entry) => entry.trim().toUpperCase())
    .filter((entry) => entry.length > 0);
}
