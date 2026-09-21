import 'server-only';

/**
 * One read, for every console screen.
 *
 * ## A refused panel is not a broken page
 *
 * Every screen in this console reads several things — the Dashboard reads five
 * — and the operator reading it holds some permissions and not others by
 * design. A 403 on one panel must not take the page down: somebody who may read
 * config but not the case queues should see the config and an explanation, not
 * an error boundary.
 *
 * So this answers `undefined` instead of throwing, and the screens render "you
 * do not hold the permission this needs" from it. That is the same posture the
 * support console takes on the API side, where a panel answers
 * `available: false` with a reason rather than failing the whole dossier.
 *
 * ## The copy lives next door, not here
 *
 * `ReadFailure` and `readFailureMessage` are in `lib/read-failure.ts` and
 * re-exported below. `components/panel.tsx` renders them and is imported by
 * Client Components; a `server-only` module reached transitively through a
 * shared layout primitive is a build failure whose stack names the primitive
 * rather than the import that caused it.
 *
 * ## Reads only
 *
 * Nothing here writes. A mutation goes through a Server Action in
 * `src/actions/`, which checks CSRF, validates against the shared schema,
 * re-checks the session and *reports its failure to the operator* — because a
 * write that silently did nothing is the one failure a console must never have.
 *
 * ## A schema is optional, and a read that passes one is the read that keeps it
 *
 * Most reads here name a hand-written interface and cast, which is what P51
 * kept finding: `Conversation` is a `.strict()` contracts schema that nothing
 * in this app parsed with, so it went three tasks without `aiSummary` and
 * nobody noticed. A caller that passes `schema` gets its answer checked; a
 * shape this console does not recognise is `'unavailable'`, the same panel an
 * outage draws, because an operator can do nothing about either and a half
 * -rendered panel is the one outcome worth avoiding.
 */

import type { z } from 'zod';

import { readFailureMessage, type ReadFailure } from '@/lib/read-failure';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export { readFailureMessage };
export type { ReadFailure };

export type ReadResult<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly reason: ReadFailure };

/** The full result, for a screen that explains what it could not show. */
export async function readApi<T>(path: string, schema?: z.ZodType<T>): Promise<ReadResult<T>> {
  const token = await accessToken();
  if (token === undefined) return { ok: false, reason: 'unauthenticated' };

  let payload: unknown;
  try {
    payload = await apiFetch<unknown>({
      path,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }

  if (schema === undefined) return { ok: true, data: payload as T };

  const parsed = schema.safeParse(payload);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

/** The data or `undefined`, for a screen that does not distinguish the failures. */
export async function readApiOrUndefined<T>(
  path: string,
  schema?: z.ZodType<T>,
): Promise<T | undefined> {
  const result = await readApi<T>(path, schema);
  return result.ok ? result.data : undefined;
}

function reasonOf(error: unknown): ReadFailure {
  if (!(error instanceof ApiError)) return 'unavailable';
  if (error.status === 401) return 'unauthenticated';
  if (error.status === 403) return 'forbidden';
  if (error.status === 404) return 'not_found';
  return 'unavailable';
}

/** A query string from defined values only, so an absent filter sends no key. */
export function queryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text.length === 0 ? '' : `?${text}`;
}
