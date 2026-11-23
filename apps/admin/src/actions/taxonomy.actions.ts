'use server';

/**
 * The taxonomy consoles' writes (`TAX-1`–`TAX-4`, feature map §3, §35, §40).
 *
 * Categories, topics and catalogue items, in one module because they are one
 * API module and one permission pair — `permission.taxonomy.read` and
 * `permission.taxonomy.edit` for the first two,
 * `permission.catalog.read`/`edit` for the third.
 *
 * ## Creating a category is this task's first acceptance criterion
 *
 * `POST /admin/categories` → a row → the **public** `/taxonomy/categories`
 * offering it to a consumer's filter list. The chain has one step in it that
 * surprises people and the form says so: a category is created `active` by
 * default, and a `disabled` one is in the admin table and in nobody's filters.
 *
 * ## Merging a topic is not a rename
 *
 * `POST /admin/topics/:id/merge` re-points every `topic_assignments` row at the
 * target and de-duplicates, then marks the source merged. It is the one write
 * here that touches other modules' rows, which is why it asks for a reason and
 * why the result reports how many assignments moved — a merge that moved
 * nothing is almost always the wrong two topics.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  CatalogItemCreateSchema,
  CatalogItemUpdateSchema,
  CategoryCreateSchema,
  CategoryFeatureEligibilityInputSchema,
  CategoryUpdateSchema,
  TopicCreateSchema,
  TopicMergeSchema,
  TopicUpdateSchema,
} from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import {
  readVenueTypeCreateForm,
  readVenueTypePatchForm,
  VENUES_PATH,
  venueTypePath,
} from '@/lib/venue-types';

/* ------------------------------------------------------------- categories */

const CATEGORIES_PATH = '/businesses/categories-services-amenities-attributes';

export interface CategoryWriteResult {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly status: string;
}

export async function createCategoryAction(
  _previous: ActionResult<CategoryWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<CategoryWriteResult>> {
  const guard = await authorise(form, 'permission.taxonomy.edit');
  if (!guard.ok) return guard;

  /*
   * `CategoryCreateSchema` refuses both `kind` and `parentId` together: a root
   * states its kind, a child states its parent. The form draws both controls —
   * one picker with "— a root —" at the top, and a kind beside it — so the
   * exclusion is resolved here rather than by asking an operator to leave a
   * select alone. Sending both would be a validation error about a field they
   * did touch.
   */
  const parentId = text(form, 'parentId');

  const parsed = CategoryCreateSchema.safeParse({
    kind: parentId === undefined ? text(form, 'kind') : undefined,
    parentId,
    name: text(form, 'name') ?? '',
    slug: text(form, 'slug') ?? '',
    icon: text(form, 'icon'),
    synonyms: list(form, 'synonyms'),
    status: text(form, 'status'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That category could not be created.');

  try {
    const created = await apiFetch<CategoryWriteResult>({
      method: 'POST',
      path: '/admin/categories',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(CATEGORIES_PATH);
    return success(created);
  } catch (error) {
    return apiFailure(error, 'That category could not be created.');
  }
}

/* --------------------------------------------- category eligibility (TAX-4) */

/**
 * Set whether a capability is available to a category: `PUT
 * /admin/category-eligibility`, an upsert on (category, capability). TASK-242:
 * the console listed these rules and offered no way to write one, and the
 * business dashboard's sections now follow them (PRD §12 q1349).
 */
export async function setCategoryEligibilityAction(
  _previous: ActionResult<{ readonly id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly id: string }>> {
  const guard = await authorise(form, 'permission.taxonomy.edit');
  if (!guard.ok) return guard;

  const parsed = CategoryFeatureEligibilityInputSchema.safeParse({
    categoryId: text(form, 'categoryId') ?? '',
    featureKey: text(form, 'featureKey') ?? '',
    enabled: text(form, 'enabled') === 'true',
    note: text(form, 'note') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That rule could not be saved.');

  try {
    const saved = await apiFetch<{ id: string }>({
      method: 'PUT',
      path: '/admin/category-eligibility',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(CATEGORIES_PATH);
    return success({ id: saved.id });
  } catch (error) {
    return apiFailure(error, 'That rule could not be saved.');
  }
}

/** Remove one rule; the capability then follows the next category up, or none. */
export async function removeCategoryEligibilityAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guard = await authorise(form, 'permission.taxonomy.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That rule could not be identified.');

  try {
    await apiFetch<void>({
      method: 'DELETE',
      path: `/admin/category-eligibility/${encodeURIComponent(id)}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(CATEGORIES_PATH);
    return success(null);
  } catch (error) {
    return apiFailure(error, 'That rule could not be removed.');
  }
}

/**
 * Rename, re-slug, re-synonym or disable a category.
 *
 * `kind` and `parentId` are absent from `CategoryUpdateSchema` and therefore
 * from this form: moving a category to another parent re-parents every listing
 * under it, and changing its kind changes which surface it appears on. Both are
 * a create and a migration rather than an edit.
 */
export async function updateCategoryAction(
  _previous: ActionResult<CategoryWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<CategoryWriteResult>> {
  const guard = await authorise(form, 'permission.taxonomy.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That category could not be identified.');

  const parsed = CategoryUpdateSchema.safeParse({
    name: text(form, 'name'),
    slug: text(form, 'slug'),
    icon: text(form, 'icon') ?? null,
    synonyms: list(form, 'synonyms'),
    status: text(form, 'status'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That category could not be saved.');

  try {
    const updated = await apiFetch<CategoryWriteResult>({
      method: 'PATCH',
      path: `/admin/categories/${encodeURIComponent(id)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(CATEGORIES_PATH);
    return success(updated);
  } catch (error) {
    return apiFailure(error, 'That category could not be saved.');
  }
}

/**
 * Which attribute groups a category asks its listings about (`TAX-3`).
 *
 * A replace, matching `PUT /admin/categories/:id/attribute-groups`: the set is
 * read as a whole — "a restaurant asks about cuisine, seating and noise" — and
 * a patch would make "no groups" indistinguishable from "no change".
 */
export async function setCategoryAttributeGroupsAction(
  _previous: ActionResult<{ readonly id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly id: string }>> {
  const guard = await authorise(form, 'permission.taxonomy.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That category could not be identified.');

  try {
    await apiFetch({
      method: 'PUT',
      path: `/admin/categories/${encodeURIComponent(id)}/attribute-groups`,
      body: { groupIds: form.getAll('groupIds').map(String) },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(CATEGORIES_PATH);
    return success({ id });
  } catch (error) {
    return apiFailure(error, 'Those attribute groups could not be saved.');
  }
}

/* ----------------------------------------------------------------- topics */

const TOPICS_PATH = '/profiles/interests-topics';

export interface TopicWriteResult {
  readonly id: string;
  readonly name: string;
}

export async function createTopicAction(
  _previous: ActionResult<TopicWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<TopicWriteResult>> {
  const guard = await authorise(form, 'permission.taxonomy.edit');
  if (!guard.ok) return guard;

  const parsed = TopicCreateSchema.safeParse({
    name: text(form, 'name') ?? '',
    slug: text(form, 'slug') ?? '',
    description: text(form, 'description'),
    status: text(form, 'status'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That topic could not be created.');

  try {
    const created = await apiFetch<TopicWriteResult>({
      method: 'POST',
      path: '/admin/topics',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(TOPICS_PATH);
    return success(created);
  } catch (error) {
    return apiFailure(error, 'That topic could not be created.');
  }
}

export async function updateTopicAction(
  _previous: ActionResult<TopicWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<TopicWriteResult>> {
  const guard = await authorise(form, 'permission.taxonomy.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That topic could not be identified.');

  const parsed = TopicUpdateSchema.safeParse({
    name: text(form, 'name'),
    slug: text(form, 'slug'),
    description: text(form, 'description') ?? null,
    status: text(form, 'status'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That topic could not be saved.');

  try {
    const updated = await apiFetch<TopicWriteResult>({
      method: 'PATCH',
      path: `/admin/topics/${encodeURIComponent(id)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(TOPICS_PATH);
    return success(updated);
  } catch (error) {
    return apiFailure(error, 'That topic could not be saved.');
  }
}

export interface TopicMergeResultView {
  readonly reassigned: number;
  readonly deduplicated: number;
}

/**
 * Fold one topic into another, carrying its assignments.
 *
 * Reported rather than silent: `reassigned` is how many `topic_assignments`
 * rows moved and `deduplicated` how many were dropped because the entity
 * already carried the target. Zero of both usually means the wrong pair — the
 * source had no assignments at all — and an operator who saw only "merged"
 * would never find out.
 */
export async function mergeTopicAction(
  _previous: ActionResult<TopicMergeResultView> | undefined,
  form: FormData,
): Promise<ActionResult<TopicMergeResultView>> {
  const guard = await authorise(form, 'permission.taxonomy.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That topic could not be identified.');

  const parsed = TopicMergeSchema.safeParse({
    targetId: text(form, 'targetId') ?? '',
    reason: text(form, 'reason'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That merge could not be run.');

  if (parsed.data.targetId === id) {
    return failure('A topic cannot be merged into itself.', {
      fieldErrors: [{ path: 'targetId', code: 'invalid', message: 'Pick a different topic.' }],
      code: 'validation_failed',
    });
  }

  try {
    const result = await apiFetch<TopicMergeResultView>({
      method: 'POST',
      path: `/admin/topics/${encodeURIComponent(id)}/merge`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(TOPICS_PATH);
    return success(result);
  } catch (error) {
    return apiFailure(error, 'That merge could not be run.');
  }
}

/* --------------------------------------------------------------- catalogs */

/*
 * Every screen that draws `CatalogScreen`: P74 put `snooze_statuses` on
 * Dating ▸ Travel/Snooze/Incognito, beside the rules that read it.
 */
const CATALOGS_PATHS = ['/profiles/prompts-opening-moves', '/dating/travel-snooze-incognito'];

function revalidateCatalogs(): void {
  for (const path of CATALOGS_PATHS) revalidatePath(path);
}

export interface CatalogItemWriteResult {
  readonly id: string;
  readonly catalog: string;
  readonly key: string;
  readonly locale: string;
}

export async function createCatalogItemAction(
  _previous: ActionResult<CatalogItemWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<CatalogItemWriteResult>> {
  const guard = await authorise(form, 'permission.catalog.edit');
  if (!guard.ok) return guard;

  const parsed = CatalogItemCreateSchema.safeParse({
    catalog: text(form, 'catalog'),
    key: text(form, 'key') ?? '',
    locale: text(form, 'locale') ?? '',
    label: text(form, 'label') ?? '',
    description: text(form, 'description'),
    position: number(form, 'position'),
    status: text(form, 'status'),
    metadata: json(form.get('metadata')) ?? {},
  });
  if (!parsed.success) return fromZod(parsed.error, 'That item could not be added.');

  try {
    const created = await apiFetch<CatalogItemWriteResult>({
      method: 'POST',
      path: '/admin/catalogs',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidateCatalogs();
    return success(created);
  } catch (error) {
    return apiFailure(error, 'That item could not be added.');
  }
}

export async function updateCatalogItemAction(
  _previous: ActionResult<CatalogItemWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<CatalogItemWriteResult>> {
  const guard = await authorise(form, 'permission.catalog.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That item could not be identified.');

  const parsed = CatalogItemUpdateSchema.safeParse({
    label: text(form, 'label'),
    description: text(form, 'description') ?? null,
    position: number(form, 'position'),
    status: text(form, 'status'),
    metadata: json(form.get('metadata')),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That item could not be saved.');

  try {
    const updated = await apiFetch<CatalogItemWriteResult>({
      method: 'PATCH',
      path: `/admin/catalogs/${encodeURIComponent(id)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidateCatalogs();
    return success(updated);
  } catch (error) {
    return apiFailure(error, 'That item could not be saved.');
  }
}

/**
 * Remove a catalogue item.
 *
 * A real delete, unlike a category or a topic, because `catalog_items` is copy
 * rather than a taxonomy anything references by id: a prompt somebody answered
 * is stored with the answer. The API is the one that knows whether that holds
 * for a given catalogue and refuses otherwise; disabling is the safe choice and
 * the button beside this one says so.
 */
export async function deleteCatalogItemAction(
  _previous: ActionResult<{ readonly id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly id: string }>> {
  const guard = await authorise(form, 'permission.catalog.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That item could not be identified.');

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/admin/catalogs/${encodeURIComponent(id)}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidateCatalogs();
    return success({ id });
  } catch (error) {
    return apiFailure(error, 'That item could not be removed.');
  }
}

/* ------------------------------------------------------------ venue types */

/**
 * Create a venue type (TASK-240, PRD TAX-5, q1347): `POST /admin/venue-types`.
 *
 * Both field lists arrive as one JSON field each (rows of boxes) and are
 * judged by `VenueTypeWriteSchema` here before any request, so a row's refusal
 * lands under that row; the API's 409 (key taken) and 422 (a category that is
 * not one) come back as its own sentence and paths. Success redirects with a
 * closed-list `?done=` — the list the page draws must be re-read, and a
 * `refresh()` after a returned success left it stale.
 */
export async function createVenueTypeAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.taxonomy.edit');
  if (!guard.ok) return guard;

  const read = readVenueTypeCreateForm(form);
  if (!read.ok) {
    return failure('That venue type could not be created as written.', {
      fieldErrors: read.fieldErrors,
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/venue-types',
      body: read.input,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That venue type could not be created.');
  }
  revalidatePath(VENUES_PATH);
  redirect(`${VENUES_PATH}?done=venue_type_created` as Route);
}

/**
 * Edit a venue type: `PATCH /admin/venue-types/:id`. Nothing is deleted —
 * a type is withdrawn by setting its status to `disabled`, which keeps every
 * answer venues and events already gave.
 */
export async function updateVenueTypeAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.taxonomy.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That venue type could not be identified.');

  const read = readVenueTypePatchForm(form);
  if (!read.ok) {
    return failure('That venue type could not be saved as written.', {
      fieldErrors: read.fieldErrors,
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'PATCH',
      path: `/admin/venue-types/${encodeURIComponent(id)}`,
      body: read.input,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That venue type could not be saved.');
  }
  revalidatePath(VENUES_PATH);
  revalidatePath(venueTypePath(id));
  redirect(`${VENUES_PATH}?done=venue_type_saved` as Route);
}

/* ----------------------------------------------------------------- shared */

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

/** A comma-separated field as a list, with the empties dropped. */
function list(form: FormData, name: string): string[] | undefined {
  const value = text(form, name);
  if (value === undefined) return undefined;
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function json(value: FormDataEntryValue | null): Record<string, unknown> | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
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
