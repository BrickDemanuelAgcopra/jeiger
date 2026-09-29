/**
 * The menu manager, as pure vocabulary (P98b · `RST-3`; feature map §22 row 5
 * "Menu & ordering", Business column "Configure/integrate"; the API is P98a's,
 * ADR-132).
 *
 * No `server-only`: the pages, the actions and the unit test all read it. Every
 * `FormData` reader here produces exactly what a contracts write schema accepts
 * and is tested against that schema (P85f: a form and a reader that disagree
 * lose an answer silently).
 *
 * ## A price is typed in the menu's currency, and parsed like a printed one
 *
 * The API stores minor units of the **menu's** currency, fixed at creation, so
 * the box is read with that currency's own exponent — a yen menu is not a
 * hundred times what somebody typed. The reader is `parsePrintedPrice`, the
 * function Menu Vision's prices go through on the server: it refuses a range
 * or a thousands separator rather than guessing. An **empty** box is "no price
 * printed" (`null`); a box with something unreadable in it is a field error,
 * never a silent `null` — "market price" and a typo are different things.
 *
 * ## An empty box is no answer, never an empty string
 *
 * A description left blank is `null`, and a position left blank is the
 * schema's default. Unticked boxes are `false`, never absent.
 */

import {
  MENU_DRAFT_MAX_ITEMS,
  MENU_DRAFT_MAX_SECTIONS,
  MenuCreateSchema,
  MenuDraftSchema,
  MenuImportCreateSchema,
  MenuItemWriteSchema,
  MenuSectionWriteSchema,
  MenuUpdateSchema,
  OrderingLinkWriteSchema,
  currencyExponent,
  parsePrintedPrice,
  type MenuCreate,
  type MenuDraft,
  type MenuImportCreate,
  type MenuItemWrite,
  type MenuSectionWrite,
  type MenuUpdate,
  type OrderingLink,
  type OrderingLinkList,
  type OrderingLinkWrite,
  type OrderingMode,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { failure, fromZod } from '@/actions/action-result';
import type { FormParse } from '@/lib/reservation-form';

/* ------------------------------------------------------------------ tabs */

/** The section's root segment under `/b/:businessId/`. */
export const MENUS_SEGMENT = 'menus';

export interface MenuTab {
  /** The path under `menus/`; empty is the list of menus. */
  readonly segment: string;
  readonly messageKey: string;
}

/**
 * The section's own link row. Every tab asks `permission.menu.manage`, like
 * every route behind it (P98a), so one node and three tabs rather than three
 * nodes.
 */
export const MENU_TABS: readonly MenuTab[] = [
  { segment: '', messageKey: 'menus.tabs.menus' },
  { segment: 'vision', messageKey: 'menus.tabs.vision' },
  { segment: 'ordering', messageKey: 'menus.tabs.ordering' },
];

export function menuPath(businessId: string, rest = ''): string {
  const suffix = rest.length === 0 ? '' : `/${rest}`;
  return `/b/${encodeURIComponent(businessId)}/${MENUS_SEGMENT}${suffix}`;
}

/* ----------------------------------------------------------------- money */

/**
 * `1250` in USD → `"12.50"`, `1250` in JPY → `"1250"`, `null` → `""` — what a
 * price box shows, by string arithmetic so nothing passes through a float.
 */
export function priceInputOf(minor: number | null, currency: string): string {
  if (minor === null) return '';
  const exponent = currencyExponent(currency);
  if (exponent === 0) return String(minor);
  const digits = String(minor).padStart(exponent + 1, '0');
  return `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
}

/** What a price box holds: nothing (`null`), an amount, or something unreadable. */
export type PriceRead =
  { readonly ok: true; readonly minor: number | null } | { readonly ok: false };

export function readPrice(typed: string, currency: string): PriceRead {
  const trimmed = typed.trim();
  if (trimmed.length === 0) return { ok: true, minor: null };
  const minor = parsePrintedPrice(trimmed, currency);
  return minor === null ? { ok: false } : { ok: true, minor };
}

export function priceMessage(currency: string): string {
  return currencyExponent(currency) === 0
    ? 'Type the price as a whole number, such as 1200, or leave it empty.'
    : 'Type the price as a number, such as 12.50, or leave it empty.';
}

/* ---------------------------------------------------------------- readers */

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function orNull(value: string): string | null {
  return value.length === 0 ? null : value;
}

/** A position box: empty is the schema's default, anything else a number the schema bounds. */
function position(form: FormData): number | undefined {
  const value = text(form, 'position');
  return value.length === 0 ? undefined : Number(value);
}

function refused<T>(path: string, message: string): FormParse<T> {
  return {
    ok: false,
    failure: failure(message, {
      fieldErrors: [{ path, code: 'invalid', message }],
      code: 'validation_failed',
    }),
  };
}

function fromParse<T>(
  parsed: { success: true; data: T } | { success: false; error: z.ZodError },
  message: string,
): FormParse<T> {
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, message) };
}

/** Values of every ticked box of one name, in document order, blanks dropped. */
function all(form: FormData, name: string): string[] {
  return form
    .getAll(name)
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter((value) => value.length > 0);
}

export function parseMenuCreateForm(form: FormData): FormParse<MenuCreate> {
  return fromParse(
    MenuCreateSchema.safeParse({
      name: text(form, 'name'),
      description: orNull(text(form, 'description')),
      currency: text(form, 'currency').toUpperCase(),
      position: position(form),
    }),
    'Check the menu’s name, currency and position.',
  );
}

export function parseMenuUpdateForm(form: FormData): FormParse<MenuUpdate> {
  return fromParse(
    MenuUpdateSchema.safeParse({
      name: text(form, 'name'),
      description: orNull(text(form, 'description')),
      position: position(form),
    }),
    'Check the menu’s name and position.',
  );
}

export function parseSectionForm(form: FormData): FormParse<MenuSectionWrite> {
  return fromParse(
    MenuSectionWriteSchema.safeParse({
      name: text(form, 'name'),
      description: orNull(text(form, 'description')),
      position: position(form),
    }),
    'Check the section’s name and position.',
  );
}

/**
 * A dish. `currency` is the menu's, read by the action from the API rather
 * than trusted from a hidden field — a price is only a number of *something*.
 */
export function parseItemForm(form: FormData, currency: string): FormParse<MenuItemWrite> {
  const price = readPrice(text(form, 'price'), currency);
  if (!price.ok) return refused('priceMinor', priceMessage(currency));
  return fromParse(
    MenuItemWriteSchema.safeParse({
      name: text(form, 'name'),
      description: orNull(text(form, 'description')),
      priceMinor: price.minor,
      dietary: all(form, 'dietary'),
      popular: form.get('popular') === 'on',
      photoIds: all(form, 'photoIds'),
      available: form.get('available') === 'on',
      position: position(form),
    }),
    'Check the dish.',
  );
}

export function parseImportForm(form: FormData): FormParse<MenuImportCreate> {
  const mediaId = text(form, 'mediaId');
  if (mediaId.length === 0) {
    return refused('mediaId', 'Choose the photograph of the menu.');
  }
  return fromParse(
    MenuImportCreateSchema.safeParse({ mediaId, currency: text(form, 'currency').toUpperCase() }),
    'Choose a photograph and the currency its prices are in.',
  );
}

export function parseOrderingLinkForm(form: FormData): FormParse<OrderingLinkWrite> {
  return fromParse(
    OrderingLinkWriteSchema.safeParse({
      provider: text(form, 'provider'),
      mode: text(form, 'mode'),
      externalRef: text(form, 'externalRef'),
    }),
    'Choose a provider and a mode, and say where to send guests.',
  );
}

/**
 * What a Menu Vision 5xx means, worded by the status because the envelope
 * carries no sentence (q680): the model was not asked or did not answer.
 */
export const VISION_UNAVAILABLE =
  'Menu Vision could not read menus just now. Nothing was stored — try again later, or add the menu by hand.';

/* --------------------------------------------------------- Menu Vision draft */

/**
 * The draft editor's control names. A section is `section.<i>.*`, a dish
 * `section.<i>.item.<j>.*`, and the counts travel as `sections` and
 * `section.<i>.items` so the reader never guesses where a list ends. The
 * editor renumbers on every render, so a removed row leaves no gap.
 */
export const DRAFT_FIELDS = {
  name: 'draft.name',
  description: 'draft.description',
  sections: 'sections',
  section: (i: number) => `section.${String(i)}`,
  item: (i: number, j: number) => `section.${String(i)}.item.${String(j)}`,
} as const;

/** How many rows a count field claims — a missing or hand-edited one is none. */
function count(form: FormData, name: string, max: number): number {
  const value = Number(text(form, name));
  return Number.isInteger(value) && value >= 0 ? Math.min(value, max) : 0;
}

/**
 * The reviewed draft, as `MenuDraftSchema` — the schema `apply` parses with,
 * so a refusal here has the path the API's would (`sections.0.items.1.name`).
 * Prices are read in the **import's** currency, from the import the action
 * re-read.
 */
export function parseDraftForm(form: FormData, currency: string): FormParse<MenuDraft> {
  const sections = [];
  const sectionCount = count(form, DRAFT_FIELDS.sections, MENU_DRAFT_MAX_SECTIONS);
  for (let i = 0; i < sectionCount; i += 1) {
    const at = DRAFT_FIELDS.section(i);
    const items = [];
    const itemCount = count(form, `${at}.items`, MENU_DRAFT_MAX_ITEMS);
    for (let j = 0; j < itemCount; j += 1) {
      const it = DRAFT_FIELDS.item(i, j);
      const price = readPrice(text(form, `${it}.price`), currency);
      if (!price.ok) {
        return refused(
          `sections.${String(i)}.items.${String(j)}.priceMinor`,
          priceMessage(currency),
        );
      }
      items.push({
        name: text(form, `${it}.name`),
        description: orNull(text(form, `${it}.description`)),
        priceMinor: price.minor,
        dietary: all(form, `${it}.dietary`),
      });
    }
    sections.push({
      name: text(form, `${at}.name`),
      description: orNull(text(form, `${at}.description`)),
      items,
    });
  }
  return fromParse(
    MenuDraftSchema.safeParse({
      name: text(form, DRAFT_FIELDS.name),
      description: orNull(text(form, DRAFT_FIELDS.description)),
      sections,
    }),
    'Check the draft: every section and dish needs a name.',
  );
}

/**
 * Where a draft field error is drawn, in words: `sections.1.items.0.name` →
 * "Section 2, dish 1". An error about the whole draft names nothing.
 */
export function draftErrorPlace(path: string): { section?: number; item?: number } {
  const match = /^sections\.(\d+)(?:\.items\.(\d+))?/u.exec(path);
  if (match === null) return {};
  const section = Number(match[1]) + 1;
  return match[2] === undefined ? { section } : { section, item: Number(match[2]) + 1 };
}

/* ------------------------------------------------------------------ ordering */

/**
 * What the link form may offer: each provider the API offers today, with the
 * modes it serves **that have no active link yet** — one active link per
 * provider and mode is the API's rule (`duplicate_link`), so offering the pair
 * again is offering a 409. A provider with nothing left is not offered.
 */
export function linkableProviders(list: OrderingLinkList): readonly {
  readonly key: string;
  readonly modes: readonly OrderingMode[];
  readonly reportsOrders: boolean;
}[] {
  const taken = new Set(list.links.map((link) => `${link.provider}:${link.mode}`));
  return list.providers
    .map((provider) => ({
      key: provider.key,
      reportsOrders: provider.reportsOrders,
      modes: provider.modes.filter((mode) => !taken.has(`${provider.key}:${mode}`)),
    }))
    .filter((provider) => provider.modes.length > 0);
}

/** A link a guest can no longer reach: its provider was switched off (`available: false`). */
export function isDormant(link: OrderingLink): boolean {
  return !link.available;
}
