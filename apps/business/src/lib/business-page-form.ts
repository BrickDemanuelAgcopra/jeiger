/**
 * Turning the page, post and portfolio editors' `FormData` into what the API
 * accepts (P82b · `PAGE-1`).
 *
 * Pure, and therefore unit-tested: no `server-only`, no fetch, no `FormData`
 * beyond reading it. `product-form.ts` is the shape this follows.
 *
 * ## A schedule is a wall clock **in the listing's timezone**
 *
 * `<input type="datetime-local">` gives `2026-09-20T14:30` — parts, not an
 * instant. Handing those to `new Date()` resolves them in whatever zone the
 * *server* runs in, which is UTC in every deployment and is nobody's evening.
 * A post belongs to a place, so its wall clock is resolved in that place's IANA
 * zone with the hours engine's own {@link instantOfZoned} — the P54 rule, and
 * the reason there is no second date implementation here. A listing with no
 * timezone resolves in UTC and the form says so.
 *
 * ## Money is minor units, and the range is a range
 *
 * An album's cost is two integers and a currency, never a float — CLAUDE.md's
 * prohibition, and `toMinorUnits` is the same conversion the product editor
 * does. An empty box is `null`: "we do not say what this cost" is not "£0".
 *
 * ## A CTA is a label over an action
 *
 * Both the page's custom CTA and an album's are `{ action, label }` where the
 * action comes from `CUSTOM_CTA_ACTIONS` — the closed catalogue minus `save`
 * and `share`, which are the page's own chrome. There is no URL field to fill
 * in, on purpose (PRD §12 q503).
 */

import {
  BUSINESS_POST_KINDS,
  CUSTOM_CTA_ACTIONS,
  PORTFOLIO_ITEM_ROLES,
  instantOfZoned,
} from '@jeiger/contracts';
import { z } from 'zod';

/* ------------------------------------------------------------------ shared */

/**
 * What a `datetime-local` box held when it was not a wall clock at all.
 *
 * A sentinel rather than `undefined`, so the schema refuses it **at its own
 * field** — `publishAt` gets the message, not the whole form — instead of the
 * API receiving an `Invalid Date`.
 */
const NOT_AN_INSTANT = 'not-an-instant';

const CtaSchema = z
  .object({
    action: z
      .string()
      .refine((value) => (CUSTOM_CTA_ACTIONS as readonly string[]).includes(value), {
        message: 'That is not an action a page button can promote.',
      }),
    label: z.string().trim().min(1).max(40),
  })
  .strict();

export function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * One id moved by one place, or `undefined` when it is not in the list.
 *
 * The reorder control sends the **whole order** it drew plus which row moved,
 * because a position is only meaningful beside its siblings and the API
 * refuses a partial list. Two people reordering at once therefore cannot
 * interleave into an order neither chose: the second one's list no longer
 * matches what the server holds and the write is refused.
 *
 * At either end the same order comes back rather than `undefined`. Sending it
 * is a legal write and keeps the button honest — a disabled-looking control
 * that silently did nothing is the thing this avoids.
 */
export function movedByOne(
  ids: readonly string[],
  moving: string,
  delta: -1 | 1,
): readonly string[] | undefined {
  const from = ids.indexOf(moving);
  if (from === -1) return undefined;

  const to = from + delta;
  if (to < 0 || to >= ids.length) return ids;

  const next = [...ids];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as string);
  return next;
}

function uuidList(form: FormData, field: string): string[] {
  return form
    .getAll(field)
    .map((value) => String(value).trim())
    .filter((value) => value.length > 0);
}

/**
 * A `{ action, label }` from two fields, or `null` when neither is filled in.
 *
 * A label with no action and an action with no label are both "no CTA": the
 * control is a pair and half of it says nothing. A *wrong* action is left for
 * the schema to refuse, so the message names the field.
 */
function readCta(form: FormData, prefix = 'cta'): unknown {
  const action = String(form.get(`${prefix}Action`) ?? '').trim();
  const label = String(form.get(`${prefix}Label`) ?? '').trim();
  if (action.length === 0 || label.length === 0) return null;
  return { action, label };
}

/** A decimal as integer minor units, rounded once. `''` is `null`. */
function toMinorUnits(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const amount = Number(trimmed);
  return Number.isFinite(amount) ? Math.round(amount * 100) : Number.NaN;
}

/**
 * `2026-09-20T14:30` in a place's zone, as an instant.
 *
 * Returns `null` for an empty box — which on a post's `publishAt` means "save
 * a draft" — and `undefined` for something that is not a wall clock at all, so
 * the caller can refuse it by field rather than send `Invalid Date`.
 */
export function instantFromLocal(value: string, timezone: string | null): Date | null | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;

  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/u.exec(trimmed);
  if (match === null) return undefined;

  const [, year, month, day, hour, minute] = match as unknown as string[];
  const parts = {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
  };
  if (parts.month < 1 || parts.month > 12 || parts.hour > 23 || parts.minute > 59) {
    return undefined;
  }

  // UTC when the listing has no timezone — the same fallback the hours table
  // makes, and the form prints which zone it used.
  return instantOfZoned(timezone ?? 'UTC', parts);
}

/** An instant back into the value a `datetime-local` input shows. */
export function localFromInstant(iso: string | null, timezone: string | null): string {
  if (iso === null) return '';
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return '';

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone ?? 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(instant);

  const of = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  const hour = of('hour') === '24' ? '00' : of('hour');
  return `${of('year')}-${of('month')}-${of('day')}T${hour}:${of('minute')}`;
}

/* ------------------------------------------------------------------ the page */

export const PageBrandingWriteSchema = z
  .object({
    logoMediaId: z.union([z.uuid(), z.null()]),
    cta: z.union([CtaSchema, z.null()]),
    slideshowMediaIds: z.array(z.uuid()).max(30),
  })
  .strict();

export function parseBrandingForm(form: FormData): Record<string, unknown> {
  return {
    logoMediaId: emptyToNull(String(form.get('logoMediaId') ?? '')),
    cta: readCta(form),
    slideshowMediaIds: slideshowWithVideo(
      uuidList(form, 'slideshowMediaIds'),
      String(form.get('slideshowVideoId') ?? '').trim(),
    ),
  };
}

/**
 * TASK-325 · `PAGE-2`. The slideshow's one video is chosen in its own control
 * and travels **in the same list as the photographs**, first — the API takes
 * one list and no wire shape gained a field. An empty choice sends no video,
 * which is how one is taken off.
 */
export function slideshowWithVideo(photoIds: readonly string[], videoId: string): string[] {
  const photos = photoIds.filter((id) => id !== videoId);
  return videoId.length === 0 ? photos : [videoId, ...photos];
}

/** The video among a stored slideshow's ids, given the listing's own videos. */
export function slideshowVideoOf(
  slideshowMediaIds: readonly string[],
  videoIds: readonly string[],
): string | null {
  const videos = new Set(videoIds);
  return slideshowMediaIds.find((id) => videos.has(id)) ?? null;
}

/* ------------------------------------------------------------------- posts */

export const PostWriteSchema = z
  .object({
    kind: z.enum(BUSINESS_POST_KINDS),
    title: z.string().trim().min(1).max(120),
    body: z.union([z.string().max(5_000), z.null()]),
    mediaIds: z.array(z.uuid()).max(20),
    cta: z.union([CtaSchema, z.null()]),
    productId: z.union([z.uuid(), z.null()]),
    publishAt: z.union([z.iso.datetime({ offset: true }), z.null()]),
    expiresAt: z.union([z.iso.datetime({ offset: true }), z.null()]),
    promoteFollowers: z.boolean(),
  })
  .strict();

/**
 * The post editor's fields.
 *
 * `publishAt` and `expiresAt` come back as `undefined` when the box held
 * something that is not a wall clock — the schema then refuses them by name
 * rather than the API receiving `Invalid Date`.
 */
export function parsePostForm(form: FormData, timezone: string | null): Record<string, unknown> {
  const publishAt = instantFromLocal(String(form.get('publishAt') ?? ''), timezone);
  const expiresAt = instantFromLocal(String(form.get('expiresAt') ?? ''), timezone);

  return {
    kind: String(form.get('kind') ?? ''),
    title: String(form.get('title') ?? '').trim(),
    body: emptyToNull(String(form.get('body') ?? '')),
    mediaIds: uuidList(form, 'mediaIds'),
    cta: readCta(form),
    productId: emptyToNull(String(form.get('productId') ?? '')),
    publishAt: publishAt === undefined ? NOT_AN_INSTANT : (publishAt?.toISOString() ?? null),
    expiresAt: expiresAt === undefined ? NOT_AN_INSTANT : (expiresAt?.toISOString() ?? null),
    promoteFollowers: form.get('promoteFollowers') === 'on',
  };
}

/* --------------------------------------------------------------- portfolio */

export const AlbumWriteSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    description: z.union([z.string().max(5_000), z.null()]),
    costMinMinor: z.union([z.int().nonnegative(), z.null()]),
    costMaxMinor: z.union([z.int().nonnegative(), z.null()]),
    costCurrency: z.union([z.string().regex(/^[A-Z]{3}$/u), z.null()]),
    timelineDays: z.union([z.int().min(1).max(3_650), z.null()]),
    cta: z.union([CtaSchema, z.null()]),
    labels: z.array(z.string().trim().min(1).max(60)).max(10),
    items: z
      .array(
        z
          .object({
            mediaId: z.uuid(),
            role: z.enum(PORTFOLIO_ITEM_ROLES),
            caption: z.union([z.string().max(280), z.null()]),
          })
          .strict(),
      )
      .max(200),
    publish: z.boolean(),
  })
  .strict();

/**
 * The album editor's fields.
 *
 * The photos are three parallel repeated fields — `itemMediaId`, `itemRole`,
 * `itemCaption` — zipped by position, because that is what a list of rows in
 * one `<form>` gives without JavaScript. An id with no role beside it is
 * dropped rather than defaulted: a half-submitted row is a bug in the editor,
 * and inventing `photo` for it would hide that.
 */
export function parseAlbumForm(form: FormData): Record<string, unknown> {
  const mediaIds = form.getAll('itemMediaId').map((value) => String(value).trim());
  const roles = form.getAll('itemRole').map((value) => String(value).trim());
  const captions = form.getAll('itemCaption').map((value) => String(value));

  const items = mediaIds
    .map((mediaId, index) => ({
      mediaId,
      role: roles[index] ?? '',
      caption: emptyToNull(captions[index] ?? ''),
    }))
    .filter((item) => item.mediaId.length > 0 && item.role.length > 0);

  const currency = String(form.get('costCurrency') ?? '')
    .trim()
    .toUpperCase();
  const timeline = String(form.get('timelineDays') ?? '').trim();

  return {
    title: String(form.get('title') ?? '').trim(),
    description: emptyToNull(String(form.get('description') ?? '')),
    costMinMinor: toMinorUnits(String(form.get('costMin') ?? '')),
    costMaxMinor: toMinorUnits(String(form.get('costMax') ?? '')),
    costCurrency: currency.length === 0 ? null : currency,
    timelineDays: timeline.length === 0 ? null : Number(timeline),
    cta: readCta(form),
    labels: form
      .getAll('labels')
      .map((value) => String(value).trim())
      .filter((value) => value.length > 0),
    items,
    publish: form.get('publish') === 'on',
  };
}

/* ---------------------------------------------------------------- sponsors */

export const SponsorWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    logoMediaId: z.uuid(),
    url: z.union([z.url().max(2_048), z.null()]),
    description: z.union([z.string().max(1_000), z.null()]),
  })
  .strict();

export function parseSponsorForm(form: FormData): Record<string, unknown> {
  return {
    name: String(form.get('name') ?? '').trim(),
    logoMediaId: String(form.get('logoMediaId') ?? '').trim(),
    url: emptyToNull(String(form.get('url') ?? '')),
    description: emptyToNull(String(form.get('description') ?? '')),
  };
}

/* ----------------------------------------------------------- group branding */

export const GroupBrandingWriteSchema = z
  .object({
    logoMediaId: z.union([z.uuid(), z.null()]),
    websiteUrl: z.union([z.url().max(2_048), z.null()]),
  })
  .strict();

export function parseGroupBrandingForm(form: FormData): Record<string, unknown> {
  return {
    logoMediaId: emptyToNull(String(form.get('logoMediaId') ?? '')),
    websiteUrl: emptyToNull(String(form.get('websiteUrl') ?? '')),
  };
}
