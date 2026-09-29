'use server';

/**
 * The menu manager's writes (P98b · `RST-3`; feature map §22 row 5; the API is
 * P98a's, ADR-132): menus, sections and dishes, Menu Vision's import → review →
 * apply or discard, and the ordering links.
 *
 * ## Every one re-reads `permission.menu.manage` at this listing
 *
 * `authorise`, as every dashboard write does; the API re-asks `RbacService.can`
 * on the call that follows. That one permission is what every P98a route asks.
 *
 * ## Taking on work is gated, finishing it is not
 *
 * Writing a menu asks the `restaurant` switch in the service (q886), and
 * reading a photograph asks `menu_vision` of the route and of the owner's plan
 * (q868). Archiving, applying a draft already read and discarding one carry
 * nothing more. `can()`'s category step needs context the API puts on the write
 * alone, so every form is drawn and the refusal is the API's own sentence
 * (P81b).
 *
 * ## A price is read in the menu's currency — the API's, not the form's
 *
 * A dish's price box is read with the currency of the menu the API says the
 * section belongs to, and a draft's with the import's; a hidden `currency`
 * field would let a hand-edited form read "1200" as yen on a dollar menu.
 *
 * ## Where each write lands
 *
 * A write the current page shows calls `refresh()` (P88e) and expires the other
 * screens drawing the same rows. A write whose result is **elsewhere** — a new
 * menu, a new dish, a draft read, a draft applied, a menu archived —
 * `redirect()`s there, outside the `try`, because `redirect` throws the signal
 * Next catches (P52).
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Menu, MenuImport, MenuItem, MenuSection, OrderingLink } from '@jeiger/contracts';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise, type Authorised } from '@/actions/guard';
import {
  VISION_UNAVAILABLE,
  menuPath,
  parseDraftForm,
  parseImportForm,
  parseItemForm,
  parseMenuCreateForm,
  parseMenuUpdateForm,
  parseOrderingLinkForm,
  parseSectionForm,
} from '@/lib/menus';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { menuImport, menus } from '@/lib/server/menus';

const MANAGE = 'permission.menu.manage';

type Write<T> = ActionResult<T>;

type Request = { method: 'POST' | 'PUT'; path: string; body?: unknown };

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

/** An id a form carries, as a path segment (an absent one is `''`, which the API answers). */
function id(form: FormData, name: string): string {
  return encodeURIComponent(String(form.get(name) ?? ''));
}

function businessOf(form: FormData): string {
  return String(form.get('businessId') ?? '');
}

async function call<T>(auth: Authorised, request: Request): Promise<T> {
  return apiFetch<T>({
    ...request,
    accessToken: auth.token,
    forward: await forwardedFromHeaders(),
  });
}

/** Expire every screen of the section; the list and a menu both draw sections and dishes. */
function expire(businessId: string): void {
  revalidatePath(menuPath(businessId), 'layout');
}

/** A write the page it came from shows: the API, then `refresh()`. */
async function inPlace<T>(
  form: FormData,
  request: (businessId: string) => Request,
): Promise<Write<T>> {
  const businessId = businessOf(form);
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;
  let answer: T;
  try {
    answer = await call<T>(allowed.auth, request(businessId));
  } catch (error) {
    return apiFailure(error);
  }
  expire(businessId);
  refresh();
  return success(answer);
}

/** The currency of the menu a section belongs to, as the API has it. */
async function currencyOfSection(businessId: string, sectionId: string): Promise<string | null> {
  const list = await menus(businessId);
  if (!list.ok) return null;
  const menu = list.data.menus.find((candidate) =>
    candidate.sections.some((section) => section.id === sectionId),
  );
  return menu?.currency ?? null;
}

/* ----------------------------------------------------------------- menus */

export async function createMenu(
  _previous: Write<Menu> | undefined,
  form: FormData,
): Promise<Write<Menu>> {
  const parsed = parseMenuCreateForm(form);
  if (!parsed.ok) return parsed.failure;
  const businessId = businessOf(form);
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;
  let menu: Menu;
  try {
    menu = await call<Menu>(allowed.auth, {
      method: 'POST',
      path: `${base(businessId)}/menus`,
      body: parsed.data,
    });
  } catch (error) {
    return apiFailure(error);
  }
  expire(businessId);
  redirect(menuPath(businessId, encodeURIComponent(menu.id)));
}

export async function saveMenu(
  _previous: Write<Menu> | undefined,
  form: FormData,
): Promise<Write<Menu>> {
  const parsed = parseMenuUpdateForm(form);
  if (!parsed.ok) return parsed.failure;
  return inPlace<Menu>(form, (businessId) => ({
    method: 'PUT',
    path: `${base(businessId)}/menus/${id(form, 'menuId')}`,
    body: parsed.data,
  }));
}

/** Archive a menu with its sections and dishes. Never gated; the menu page no longer exists after. */
export async function archiveMenu(
  _previous: Write<null> | undefined,
  form: FormData,
): Promise<Write<null>> {
  const businessId = businessOf(form);
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;
  try {
    await call(allowed.auth, {
      method: 'POST',
      path: `${base(businessId)}/menus/${id(form, 'menuId')}/archive`,
    });
  } catch (error) {
    return apiFailure(error);
  }
  expire(businessId);
  redirect(`${menuPath(businessId)}?done=archived`);
}

/* -------------------------------------------------------------- sections */

export async function createSection(
  _previous: Write<MenuSection> | undefined,
  form: FormData,
): Promise<Write<MenuSection>> {
  const parsed = parseSectionForm(form);
  if (!parsed.ok) return parsed.failure;
  return inPlace<MenuSection>(form, (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/menus/${id(form, 'menuId')}/sections`,
    body: parsed.data,
  }));
}

export async function saveSection(
  _previous: Write<MenuSection> | undefined,
  form: FormData,
): Promise<Write<MenuSection>> {
  const parsed = parseSectionForm(form);
  if (!parsed.ok) return parsed.failure;
  return inPlace<MenuSection>(form, (businessId) => ({
    method: 'PUT',
    path: `${base(businessId)}/menu-sections/${id(form, 'sectionId')}`,
    body: parsed.data,
  }));
}

/** Archive a section with its dishes. Never gated. */
export async function archiveSection(
  _previous: Write<null> | undefined,
  form: FormData,
): Promise<Write<null>> {
  return inPlace<null>(form, (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/menu-sections/${id(form, 'sectionId')}/archive`,
  }));
}

/* ---------------------------------------------------------------- dishes */

async function writeItem(
  form: FormData,
  sectionId: string,
  request: (businessId: string, body: unknown) => Request,
): Promise<Write<MenuItem>> {
  const businessId = businessOf(form);
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;
  const currency = await currencyOfSection(businessId, sectionId);
  if (currency === null) return failure('That section is not on any of this listing’s menus.');
  const parsed = parseItemForm(form, currency);
  if (!parsed.ok) return parsed.failure;
  let item: MenuItem;
  try {
    item = await call<MenuItem>(allowed.auth, request(businessId, parsed.data));
  } catch (error) {
    return apiFailure(error);
  }
  expire(businessId);
  return success(item);
}

/** A new dish; the manager lands back on its menu, where it now is. */
export async function createItem(
  _previous: Write<MenuItem> | undefined,
  form: FormData,
): Promise<Write<MenuItem>> {
  const sectionId = String(form.get('sectionId') ?? '');
  const result = await writeItem(form, sectionId, (businessId, body) => ({
    method: 'POST',
    path: `${base(businessId)}/menu-sections/${encodeURIComponent(sectionId)}/items`,
    body,
  }));
  if (!result.ok) return result;
  /*
   * No `#dish-<id>` fragment: WebKit, landing on a Server Action redirect that
   * carried one, never navigated on the next link click (the P98b browser run
   * found it — the Edit link sat there for thirty seconds).
   */
  redirect(`${menuPath(businessOf(form), id(form, 'menuId'))}?done=dish`);
}

export async function saveItem(
  _previous: Write<MenuItem> | undefined,
  form: FormData,
): Promise<Write<MenuItem>> {
  const result = await writeItem(form, String(form.get('sectionId') ?? ''), (businessId, body) => ({
    method: 'PUT',
    path: `${base(businessId)}/menu-items/${id(form, 'itemId')}`,
    body,
  }));
  if (result.ok) refresh();
  return result;
}

/** Take a dish off the menu. Never gated; its page no longer exists after. */
export async function archiveItem(
  _previous: Write<null> | undefined,
  form: FormData,
): Promise<Write<null>> {
  const businessId = businessOf(form);
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;
  try {
    await call(allowed.auth, {
      method: 'POST',
      path: `${base(businessId)}/menu-items/${id(form, 'itemId')}/archive`,
    });
  } catch (error) {
    return apiFailure(error);
  }
  expire(businessId);
  redirect(`${menuPath(businessId, id(form, 'menuId'))}?done=dish-archived`);
}

/* ----------------------------------------------------------- Menu Vision */

/** Read a photograph into a draft, then open the draft for review. */
export async function startMenuImport(
  _previous: Write<MenuImport> | undefined,
  form: FormData,
): Promise<Write<MenuImport>> {
  const parsed = parseImportForm(form);
  if (!parsed.ok) return parsed.failure;
  const businessId = businessOf(form);
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;
  let imported: MenuImport;
  try {
    imported = await call<MenuImport>(allowed.auth, {
      method: 'POST',
      path: `${base(businessId)}/menu-imports`,
      body: parsed.data,
    });
  } catch (error) {
    /*
     * `vision_unavailable` is a 503, and `AllExceptionsFilter` strips a 5xx's
     * message and reason on purpose (q680) — so the status is all there is to
     * word, and what it means is the thing somebody needs to know: nothing
     * was read and nothing was stored.
     */
    if (error instanceof ApiError && error.status >= 500) {
      return failure(VISION_UNAVAILABLE, { code: 'unavailable' });
    }
    return apiFailure(error);
  }
  expire(businessId);
  redirect(menuPath(businessId, `vision/${encodeURIComponent(imported.id)}`));
}

/** Publish the reviewed draft as a new menu, and open that menu. Not gated by the plan. */
export async function applyMenuImport(
  _previous: Write<MenuImport> | undefined,
  form: FormData,
): Promise<Write<MenuImport>> {
  const businessId = businessOf(form);
  const importId = String(form.get('importId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;
  // The import's currency, from the API — the prices were read in it.
  const current = await menuImport(businessId, importId);
  if (!current.ok) return failure('That draft could not be read. Reload the page and try again.');
  const parsed = parseDraftForm(form, current.data.currency);
  if (!parsed.ok) return parsed.failure;
  let applied: MenuImport;
  try {
    applied = await call<MenuImport>(allowed.auth, {
      method: 'POST',
      path: `${base(businessId)}/menu-imports/${encodeURIComponent(importId)}/apply`,
      body: parsed.data,
    });
  } catch (error) {
    return apiFailure(error);
  }
  expire(businessId);
  redirect(menuPath(businessId, encodeURIComponent(applied.appliedMenuId ?? '')));
}

export async function discardMenuImport(
  _previous: Write<MenuImport> | undefined,
  form: FormData,
): Promise<Write<MenuImport>> {
  const businessId = businessOf(form);
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;
  try {
    await call<MenuImport>(allowed.auth, {
      method: 'POST',
      path: `${base(businessId)}/menu-imports/${id(form, 'importId')}/discard`,
    });
  } catch (error) {
    return apiFailure(error);
  }
  expire(businessId);
  redirect(`${menuPath(businessId, 'vision')}?done=discarded`);
}

/* -------------------------------------------------------------- ordering */

export async function linkOrdering(
  _previous: Write<OrderingLink> | undefined,
  form: FormData,
): Promise<Write<OrderingLink>> {
  const parsed = parseOrderingLinkForm(form);
  if (!parsed.ok) return parsed.failure;
  return inPlace<OrderingLink>(form, (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/ordering/links`,
    body: parsed.data,
  }));
}

/** Stop offering a link. Never gated. */
export async function unlinkOrdering(
  _previous: Write<null> | undefined,
  form: FormData,
): Promise<Write<null>> {
  return inPlace<null>(form, (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/ordering/links/${id(form, 'linkId')}/archive`,
  }));
}
