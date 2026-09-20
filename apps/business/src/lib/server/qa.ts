import 'server-only';

/**
 * The questions people have asked about this listing (`QA-1`, feature map §20;
 * P83d · TASK-083d).
 *
 * ## The reads are the *consumer* routes, deliberately
 *
 * `reviews.ts`'s argument, and the same shape: `GET /businesses/:id/qa` is
 * `@Public()` and answers the same rows a visitor sees — plus, because the
 * request carries this person's token, the `can*` booleans resolved for them.
 * A business-scoped duplicate would be a second read path over one table with
 * one chance of the two disagreeing about what "published" means.
 *
 * It also means this console cannot see something a visitor cannot. A question
 * Trust & Safety removed is absent here too, which is right: there is no
 * business-side moderation queue on purpose (PRD §12 q558), because a question
 * is *about* the listing and its subject may not decide what stays visible.
 *
 * ## Unanswered first is this screen's own ordering
 *
 * The API returns questions newest first and orders each question's *answers*;
 * it has no "unanswered" filter, and asking for one would be a requirement
 * nobody wrote. So the page is read as it comes and the screen partitions it —
 * which is honest about what it is doing, and cheap, because a listing's
 * questions are counted in dozens.
 */

import {
  QaQuestionPageSchema,
  QaRulesSchema,
  type QaQuestionPage,
  type QaRules,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export const QA_PAGE_SIZE = 25;

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

/** Parse a successful read; a shape this app does not recognise is `unavailable`. */
async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const checked = schema.safeParse(result.data);
  return checked.success ? { ok: true, data: checked.data } : { ok: false, reason: 'unavailable' };
}

/** This listing's questions, each with the answers it already has. */
export async function listQuestions(
  businessId: string,
  options: { readonly offset?: number } = {},
): Promise<ReadResult<QaQuestionPage>> {
  const query = queryString({ limit: QA_PAGE_SIZE, offset: options.offset ?? 0, sort: 'helpful' });
  return parsed(`${base(businessId)}/qa${query}`, QaQuestionPageSchema);
}

/**
 * The lengths the answer box may not exceed, read from the owner.
 *
 * `qa.limits.answerMax` is a region-scoped config row and the wire ceiling is
 * ten times it, so a box built from `QA_ANSWER_CEILING` would accept a page of
 * text the API refuses. `canAsk` is on the same read and is not used here —
 * this console answers, it does not ask.
 */
export async function qaRules(businessId: string): Promise<ReadResult<QaRules>> {
  return parsed(`${base(businessId)}/qa/rules`, QaRulesSchema);
}
