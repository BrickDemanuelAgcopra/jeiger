/**
 * The response envelopes, as schemas.
 *
 * `@jeiger/contracts` owns every *entity* shape — a `Collection`, a `Review`, a
 * `MasonryCard`. What it does not own is the two-line wrapper each list
 * endpoint puts around one (`{ items }`, `{ items, total }`,
 * `{ items, nextCursor }`), because those are the API's pagination contract
 * rather than a domain shape, and `apps/api` declares them as Swagger response
 * classes.
 *
 * So they are declared once here rather than inline at eleven call sites. Two
 * reasons that is not merely tidier:
 *
 * - **A list endpoint that grows a cursor is one edit.** `GET /collections`
 *   returns `{ items }` today; the day it paginates, the schema changes here and
 *   every caller keeps compiling or stops, rather than silently ignoring the new
 *   field.
 * - **Parsing is the point.** `apps/web` casts these (`apiFetch<{items: X[]}>`)
 *   because a Server Component that renders the wrong shape shows a broken page
 *   the developer sees. A phone renders it into a recycled FlashList cell, where
 *   `undefined.name` is a red screen in production. So the mobile client parses,
 *   and these are what it parses against.
 *
 * Every wrapper is **loose** rather than `.strict()`, which is the opposite of
 * the rule for request bodies. A response that grew a field is an API ahead of
 * this app — a phone on the store cannot be updated in step with a deploy — and
 * refusing it would break the installed base on the day of a release. A request
 * that carries an unknown field is a client bug and stays strict.
 */

import { z } from 'zod';

/** `{ items }` — the plain list. */
export function listOf<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item) }).loose();
}

/** `{ items, total }` — a list with a count for "showing 20 of 143". */
export function countedListOf<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), total: z.number().int().nonnegative() }).loose();
}

/** `{ items, nextCursor }` — keyset pagination, which is what a feed uses. */
export function cursorListOf<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), nextCursor: z.string().nullable() }).loose();
}

/**
 * A response nothing reads.
 *
 * `z.unknown()` rather than `z.void()`: the API answers several mutations with a
 * body the app ignores (the updated row, a count), and a schema that refused it
 * would turn a successful call into a parse error.
 */
export const IgnoredSchema = z.unknown();
