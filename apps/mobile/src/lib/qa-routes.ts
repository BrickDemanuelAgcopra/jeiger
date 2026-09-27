/**
 * Where the phone's Q&A screens live, and the reading of their parameters
 * (TASK-094g · `QA-1`).
 *
 * `/biz/{{businessSlug}}/qa/{{questionId}}` is what the seeded new-answer
 * notice carries (`QA_DEEP_LINK_TEMPLATES`), and `businessQaPath` /
 * `businessQuestionPath` are `@jeiger/contracts`' — so the push, the web route
 * and the phone's screen files agree because the path is written once (P81b,
 * q541). A test resolves each through `pathFromDeepLink` to a file. Parameter
 * readers stay out of the route files (a route file exports its screen and
 * nothing else).
 */

import type { Href } from 'expo-router';
import {
  businessQaPath,
  businessQuestionPath,
  IdSchema,
  QA_SORTS,
  type QaSort,
} from '@jeiger/contracts';

/** A listing's Q&A tab. */
export function qaScreenPath(slug: string): Href {
  return businessQaPath(slug) as Href;
}

/** One question — the screen a new-answer push opens. */
export function questionScreenPath(slug: string, questionId: string): Href {
  return businessQuestionPath(slug, questionId) as Href;
}

/** Expo Router hands a repeated parameter over as an array; the first is the one. */
function first(value: string | string[] | undefined): string | undefined {
  const one = Array.isArray(value) ? value[0] : value;
  return one === undefined || one.length === 0 ? undefined : one;
}

/** A question id from the path, or nothing: a value that is not an id names nothing. */
export function readQuestionId(value: string | string[] | undefined): string | undefined {
  const raw = first(value);
  return raw !== undefined && IdSchema.safeParse(raw).success ? raw : undefined;
}

/** A hand-edited `?sort=` falls back rather than reaching the API to be refused. */
export function readQaSort(value: string | string[] | undefined): QaSort {
  const raw = first(value);
  return raw !== undefined && (QA_SORTS as readonly string[]).includes(raw)
    ? (raw as QaSort)
    : 'helpful';
}
