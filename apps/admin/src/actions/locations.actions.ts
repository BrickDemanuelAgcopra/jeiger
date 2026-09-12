'use server';

/**
 * The Locations console's writes (`GEO-1`, `GEO-2`, feature map §40 Locations).
 *
 * ## Every write is a whole location, because the API's is
 *
 * `PUT /admin/locations/:id` is a replace and its own summary says why: "a
 * location is read as a whole — this parent, this name, these regional settings
 * — and a partial update of one dimension is how a hierarchy comes to mean
 * something nobody intended." A console that sent only the changed field would
 * clear the timezone of every city somebody marked featured, so the form posts
 * every field and this builds the whole object.
 *
 * The one exception is {@link setBoundaryAction}, which the API also separates:
 * the geometry is megabytes and the row is not, and sending them together would
 * mean re-uploading a country's outline to rename it.
 *
 * ## `LocationInputSchema` is parsed here as well as at the API
 *
 * The shared schema carries the two rules a hierarchy depends on — only a
 * country may have no parent, and a country may not have one — so a mis-parented
 * row is refused with the field path rather than as a 422 the operator has to
 * map back onto a form. `canParentLocation` is the API's second check and this
 * app does not duplicate it: the parent picker only offers the kind above.
 */

import { revalidatePath } from 'next/cache';
import { LocationBoundarySchema, LocationInputSchema, boundaryPointCount } from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

export interface LocationWriteResult {
  readonly id: string;
  readonly name: string;
}

/**
 * What the form posts, before `LocationInputSchema` sees it.
 *
 * `FormData` carries strings, so every optional field arrives as `''` for
 * "cleared" and every boolean as present-or-absent. Mapping that to
 * `null`/`undefined` is the whole of this layer, and it is done once rather
 * than per field at the call sites.
 */
function locationFromForm(form: FormData): unknown {
  const centroidLat = text(form, 'latitude');
  const centroidLon = text(form, 'longitude');

  return {
    kind: text(form, 'kind'),
    // A country's parent must be absent rather than null-but-present; the
    // schema's two refinements read `!= null`, so both work — `null` is used so
    // "cleared" and "never set" are the same value on the wire.
    parentId: text(form, 'parentId') ?? null,
    name: text(form, 'name') ?? '',
    slug: text(form, 'slug') ?? '',
    code: text(form, 'code') ?? null,
    centroid:
      centroidLat === undefined || centroidLon === undefined
        ? null
        : { latitude: Number(centroidLat), longitude: Number(centroidLon) },
    timezone: text(form, 'timezone') ?? null,
    currency: text(form, 'currency') ?? null,
    language: text(form, 'language') ?? null,
    featured: form.get('featured') !== null,
    supported: form.get('supported') !== null,
    population: text(form, 'population') === undefined ? null : Number(text(form, 'population')),
    overrides: parseJson(form.get('overrides')) ?? {},
  };
}

export async function createLocationAction(
  _previous: ActionResult<LocationWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<LocationWriteResult>> {
  const guard = await authorise(form, 'permission.location.edit');
  if (!guard.ok) return guard;

  const parsed = LocationInputSchema.safeParse(locationFromForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That location could not be added.');

  try {
    const created = await apiFetch<LocationWriteResult>({
      method: 'POST',
      path: '/admin/locations',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidateKind(parsed.data.kind);
    return success({ id: created.id, name: created.name });
  } catch (error) {
    return apiFailure(error, 'That location could not be added.');
  }
}

export async function updateLocationAction(
  _previous: ActionResult<LocationWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<LocationWriteResult>> {
  const guard = await authorise(form, 'permission.location.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That location could not be identified.');

  const parsed = LocationInputSchema.safeParse(locationFromForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That location could not be saved.');

  try {
    const updated = await apiFetch<LocationWriteResult>({
      method: 'PUT',
      path: `/admin/locations/${encodeURIComponent(id)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidateKind(parsed.data.kind);
    return success({ id: updated.id, name: updated.name });
  } catch (error) {
    return apiFailure(error, 'That location could not be saved.');
  }
}

/**
 * Upload, replace or clear a boundary (feature map §4's neighborhood polygons).
 *
 * The file is parsed here against `LocationBoundarySchema` — the same schema
 * the API applies — so the two failures an operator actually hits are named
 * rather than becoming a generic 422: a `Feature` wrapper, which is a file
 * exported from the wrong menu, and a ring that does not close. The point count
 * is reported on success because `geo.max_polygon_points` is what refuses the
 * next one, and knowing the number is what lets somebody simplify the shape.
 */
export async function setBoundaryAction(
  _previous: ActionResult<{ readonly points: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly points: number }>> {
  const guard = await authorise(form, 'permission.location.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  const kind = String(form.get('kind') ?? '');
  if (id.length === 0) return failure('That location could not be identified.');

  const raw = String(form.get('boundary') ?? '').trim();
  const clearing = raw.length === 0;

  let boundary: unknown = null;
  if (!clearing) {
    const json = parseJson(raw);
    if (json === undefined) {
      return failure('That is not valid GeoJSON — the file could not be parsed at all.', {
        fieldErrors: [{ path: 'boundary', code: 'invalid', message: 'Not JSON.' }],
        code: 'validation_failed',
      });
    }

    const parsed = LocationBoundarySchema.safeParse(json);
    if (!parsed.success) {
      return fromZod(
        parsed.error,
        'That boundary is not a GeoJSON Polygon or MultiPolygon. A Feature wrapper is refused ' +
          'rather than unwrapped — export the geometry itself.',
      );
    }
    boundary = parsed.data;
  }

  try {
    await apiFetch({
      method: 'PUT',
      path: `/admin/locations/${encodeURIComponent(id)}/boundary`,
      body: { boundary },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidateKind(kind);
    return success({
      points: boundary === null ? 0 : boundaryPointCount(boundary as never),
    });
  } catch (error) {
    return apiFailure(error, 'That boundary could not be saved.');
  }
}

/**
 * Remove a location.
 *
 * The API refuses this while it has children, and its own summary says what to
 * do instead: `supported: false` for a place JEIGER does not operate in, so the
 * row stays and an address in it still resolves. The button copy says the same,
 * because a delete that is usually the wrong choice needs saying next to the
 * delete.
 */
export async function deleteLocationAction(
  _previous: ActionResult<{ readonly id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly id: string }>> {
  const guard = await authorise(form, 'permission.location.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  const kind = String(form.get('kind') ?? '');
  if (id.length === 0) return failure('That location could not be identified.');

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/admin/locations/${encodeURIComponent(id)}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidateKind(kind);
    return success({ id });
  } catch (error) {
    return apiFailure(error, 'That location could not be removed.');
  }
}

/** The screen a kind is shown on. `state` and `city` are §40's own labels. */
const PATH_FOR_KIND: Record<string, string> = {
  country: '/locations/countries',
  state: '/locations/states',
  city: '/locations/cities',
  neighborhood: '/locations/neighborhoods',
};

function revalidateKind(kind: string): void {
  const path = PATH_FOR_KIND[kind];
  // A kind with no screen of its own — `county`, `postcode` — still exists in
  // the table and is edited from the nearest screen, so revalidating the
  // section is right rather than doing nothing.
  revalidatePath(path ?? '/locations');
}

/** A form field as a trimmed string, or `undefined` when it was left empty. */
function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function parseJson(value: FormDataEntryValue | string | null): unknown {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
