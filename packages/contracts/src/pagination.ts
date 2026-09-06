/**
 * Cursor pagination.
 *
 * Every JEIGER list is cursor-paginated, never offset-paginated: the masonry
 * home feed re-ranks continuously and an offset would duplicate or skip cards
 * between pages (PDD §7, `HOME-*`).
 *
 * A cursor is **opaque to clients** — a base64url-encoded JSON payload whose
 * shape belongs to the module that issued it. PDD §7.3 defines the feed's
 * payload as `(seed, lastScore, lastProductId)`; other modules use their own.
 * Clients only ever echo the string back.
 */

import { z } from 'zod';

/** Absolute ceiling on a page size, so a client cannot ask for the whole table. */
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 20;

export const CursorSchema = z.base64url();
export type Cursor = z.infer<typeof CursorSchema>;

export const PageQuerySchema = z
  .object({
    cursor: CursorSchema.optional(),
    limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  })
  .strict();
export type PageQuery = z.infer<typeof PageQuerySchema>;

/**
 * Wrap an item schema into a page envelope.
 *
 * `nextCursor` is `null` — not absent — on the last page, so a client can tell
 * "no more results" from "this field was omitted by a stale server".
 */
export function pageOf<T extends z.ZodType>(item: T) {
  return z
    .object({
      items: z.array(item),
      nextCursor: CursorSchema.nullable(),
      hasMore: z.boolean(),
    })
    .strict();
}

export type Page<T> = {
  items: T[];
  nextCursor: Cursor | null;
  hasMore: boolean;
};

/*
 * base64url is implemented on the web-standard globals (`TextEncoder`, `btoa`,
 * `atob`) rather than on Node's `Buffer`, because this package is imported by
 * `apps/web`/`apps/mobile` client code as well as by `apps/api`.
 */

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value
    .replaceAll('-', '+')
    .replaceAll('_', '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Encode a module's cursor payload into the opaque wire string. */
export function encodeCursor(payload: unknown): Cursor {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
}

/**
 * Decode and validate a cursor against the payload schema that issued it.
 *
 * Returns `null` rather than throwing when the cursor is absent, malformed or
 * does not match the schema. A tampered cursor is therefore treated as "start
 * from the beginning" — it never becomes a way to inject a query fragment.
 */
export function decodeCursor<T extends z.ZodType>(
  schema: T,
  cursor: string | undefined | null,
): z.infer<T> | null {
  if (cursor === undefined || cursor === null || cursor === '') return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder().decode(fromBase64Url(cursor)));
  } catch {
    return null;
  }
  const parsed = schema.safeParse(decoded);
  return parsed.success ? (parsed.data as z.infer<T>) : null;
}
