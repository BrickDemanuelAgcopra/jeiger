/**
 * Where the phone's Request-a-Quote and appointment screens live, and the
 * reading of their parameters (TASK-094f · `SVC-1`).
 *
 * `/projects/{{projectId}}` and `/appointments/{{appointmentId}}` are what
 * `ServicesAnnouncer` writes into every consumer message, so they are
 * `@jeiger/contracts`' (`serviceProjectPath`, `appointmentPath`) and a test
 * resolves each through `pathFromDeepLink` to a screen file. The listing's two
 * sub-screens and the new-request screen are the web's paths too
 * (`/biz/:slug/quote`, `/biz/:slug/book?lead=`, `/projects/new?business=&category=`),
 * so a shared web link opens the same screen here. Parameter readers are kept
 * out of the route files (a route file exports its screen and nothing else).
 */

import type { Href } from 'expo-router';
import { IdSchema } from '@jeiger/contracts';

export const MY_PROJECTS_PATH = '/projects' satisfies Href;
export const MY_APPOINTMENTS_PATH = '/appointments' satisfies Href;

/** Request Quote on one business — what `BIZ-5`'s button opens. */
export function businessQuotePath(slug: string): Href {
  return `/biz/${encodeURIComponent(slug)}/quote`;
}

/** Book an appointment at one business, optionally about one of its quotes. */
export function businessBookPath(slug: string, leadId?: string): Href {
  const base = `/biz/${encodeURIComponent(slug)}/book` as const;
  return leadId === undefined ? base : `${base}?lead=${encodeURIComponent(leadId)}`;
}

/**
 * A new request. `business` is the listing it started from, which the draft is
 * then offered to; `category` skips the choice. Both are ids, never words.
 */
export function newProjectPath(options: { business?: string; category?: string } = {}): Href {
  const parts: string[] = [];
  if (options.business !== undefined)
    parts.push(`business=${encodeURIComponent(options.business)}`);
  if (options.category !== undefined)
    parts.push(`category=${encodeURIComponent(options.category)}`);
  return parts.length === 0 ? '/projects/new' : `/projects/new?${parts.join('&')}`;
}

/**
 * What the project screen may say it just did — a closed list, so a link
 * cannot put words on the screen (the web's `PROJECT_OUTCOMES`).
 */
export const PROJECT_OUTCOMES = [
  'saved',
  'sent',
  'hired',
  'closed',
  'cancelled',
  'broadcast',
  'photos',
] as const;
export type ProjectOutcome = (typeof PROJECT_OUTCOMES)[number];

/**
 * The project screen, remembering the listing it started from (so Send can
 * offer it) and what was just done there.
 */
export function projectScreenPath(
  projectId: string,
  options: { readonly business?: string | undefined; readonly done?: ProjectOutcome } = {},
): Href {
  const parts: string[] = [];
  if (options.business !== undefined)
    parts.push(`business=${encodeURIComponent(options.business)}`);
  if (options.done !== undefined) parts.push(`done=${options.done}`);
  const base = `/projects/${encodeURIComponent(projectId)}` as const;
  return parts.length === 0 ? base : `${base}?${parts.join('&')}`;
}

/** A `?done=` from the closed list, or nothing. */
export function readOutcomeParam(value: string | string[] | undefined): ProjectOutcome | undefined {
  const raw = first(value);
  return raw !== undefined && (PROJECT_OUTCOMES as readonly string[]).includes(raw)
    ? (raw as ProjectOutcome)
    : undefined;
}

/** Expo Router hands a repeated parameter over as an array; the first is the one. */
function first(value: string | string[] | undefined): string | undefined {
  const one = Array.isArray(value) ? value[0] : value;
  return one === undefined || one.length === 0 ? undefined : one;
}

/** An id from a parameter, or nothing: a value that is not an id names nothing. */
export function readIdParam(value: string | string[] | undefined): string | undefined {
  const raw = first(value);
  return raw !== undefined && IdSchema.safeParse(raw).success ? raw : undefined;
}
