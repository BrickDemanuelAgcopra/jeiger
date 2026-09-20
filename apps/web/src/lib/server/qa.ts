import 'server-only';

/**
 * The listing's Q&A, as this app reads it — `QA-1`, feature map §20
 * (P83d · TASK-083d).
 *
 * ## Read signed in when there is a session, and anonymously otherwise
 *
 * Both reads are `@Public()`, but every `can*` boolean on a question and its
 * answers is resolved **for the caller**: a signed-out reader is told they may
 * do nothing, which is true, and a signed-in one is told which of Edit, Delete,
 * Vote and Answer would actually be accepted. So the token is sent when there
 * is one, and the page still renders without it. That is the whole reason the
 * list is not `"use cache"`d the way {@link filterPanel} is — two visitors get
 * two different answers to "may I press this?".
 *
 * ## A refusal is a missing section, not an error page
 *
 * `business_qa` off is a **503** from every route including the reads (the flag
 * is a property of the deployment, not of the caller), and a listing the viewer
 * may not see is a 404. Both resolve to `null` here and the tab simply says
 * there is no Q&A — there is nothing a reader could do about either, and an
 * error boundary over "this shop has no questions section" would be a lie about
 * the product. Anything else throws, because a 500 rendered as an empty tab is
 * the failure that never gets reported.
 */

import {
  QaQuestionPageSchema,
  QaQuestionSchema,
  QaRulesSchema,
  type QaQuestion,
  type QaQuestionPage,
  type QaRules,
  type QaSort,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** A page of questions, and the two facts a page needs beside them. */
export const QA_PAGE_SIZE = 10;

/**
 * One read, parsed, with the session attached when there is one.
 *
 * `route` names the endpoint in the thrown error rather than the path, for the
 * reason `lib/server/dating.ts` gives: a path carries ids.
 */
async function read<T>(route: string, path: string, schema: z.ZodType<T>): Promise<T | null> {
  const token = await accessToken();

  let payload: unknown;
  try {
    payload = await apiFetch<unknown>({
      path,
      ...(token === undefined ? {} : { accessToken: token }),
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // 404: no such listing, or not visible. 503: `business_qa` is off.
    // Both mean "there is no Q&A section here".
    if (error.status === 404 || error.status === 503) return null;
    throw error;
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

/** `GET /businesses/:businessId/qa/rules` — what the composers may not set. */
export async function qaRules(businessId: string): Promise<QaRules | null> {
  return read(
    'GET /businesses/:businessId/qa/rules',
    `/businesses/${businessId}/qa/rules`,
    QaRulesSchema,
  );
}

/** `GET /businesses/:businessId/qa` — the questions, each with its top answers. */
export async function questions(
  businessId: string,
  options: { sort: QaSort; offset: number },
): Promise<QaQuestionPage | null> {
  const query = new URLSearchParams({
    sort: options.sort,
    limit: String(QA_PAGE_SIZE),
    offset: String(options.offset),
  });
  return read(
    'GET /businesses/:businessId/qa',
    `/businesses/${businessId}/qa?${query.toString()}`,
    QaQuestionPageSchema,
  );
}

/** `GET /qa/questions/:questionId` — one question with **every** answer. */
export async function question(questionId: string): Promise<QaQuestion | null> {
  return read('GET /qa/questions/:questionId', `/qa/questions/${questionId}`, QaQuestionSchema);
}
