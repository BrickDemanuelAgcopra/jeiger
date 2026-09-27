/**
 * A listing's questions and answers, and the grounded AI answer (`QA-1`,
 * feature map §20; TASK-094g — the phone twin of `apps/web`'s `lib/server/qa.ts`
 * and `actions/qa.actions.ts`).
 *
 * ## Reads: a missing section is `null`
 *
 * `business_qa` off is a **503** from every route including the reads (the flag
 * is a property of the deployment, not of the reader), and a listing the viewer
 * may not see is a 404. Both mean "there is no Q&A section here", which is a
 * sentence on the screen and nothing a reader could act on — so the reads use
 * the phone's `Read<T>` and the screen treats `null` and a `Refused` alike.
 * Every answer is **parsed with the contracts wire schema**, never cast.
 *
 * ## Writes: nothing is optimistic
 *
 * Every write is followed by a re-read of the question or the page, because the
 * helpful count, the follow state and the answers are what the API said — a
 * vote the server refused but the screen accepted would disagree with the next
 * read and nobody could tell which was right (the web's rule). `follow` answers
 * 204 with no body, which makes the re-read the only way to know.
 *
 * ## The AI answer is a press, never a read
 *
 * `POST /businesses/:id/qa/ai` is a model call this deployment pays for, so it
 * runs when somebody asks, never when a screen opens (P83b's rule). An
 * unrecognised shape is the same as `available: false`: a section to leave out,
 * not an error.
 */

import {
  QaAiAnswerSchema,
  QaAnswerWriteSchema,
  QaQuestionPageSchema,
  QaQuestionSchema,
  QaQuestionWriteSchema,
  QaRulesSchema,
  type QaAiAnswer,
  type QaQuestion,
  type QaQuestionPage,
  type QaRules,
  type QaSort,
} from '@jeiger/contracts';
import { z } from 'zod';

import { api, ApiError, apiVoid, query } from './client';
import type { Read } from './refusal';

/** A page of questions — the web's `QA_PAGE_SIZE`. */
export const QA_PAGE_SIZE = 10;

/** One read, with the refusal statuses turned into a value. */
async function read<T>(path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  try {
    return await api({ path }, schema);
  } catch (caught) {
    if (!(caught instanceof ApiError)) throw caught;
    if (caught.status === 404 || caught.status === 400) return null;
    if (caught.status === 403 || caught.status === 409 || caught.status === 503) {
      return {
        refused: true,
        status: caught.status,
        reason: caught.denyReason,
        message: caught.message,
      };
    }
    throw caught;
  }
}

const businessPath = (businessId: string, rest = ''): string =>
  `/businesses/${encodeURIComponent(businessId)}/qa${rest}`;

/* ------------------------------------------------------------------- reads */

/** `GET /businesses/:businessId/qa/rules` — what the composers may not set. */
export async function qaRules(businessId: string): Promise<Read<QaRules>> {
  return read(businessPath(businessId, '/rules'), QaRulesSchema);
}

/** `GET /businesses/:businessId/qa` — the questions, each with its first answers. */
export async function qaQuestions(
  businessId: string,
  options: { readonly sort: QaSort; readonly offset: number },
): Promise<Read<QaQuestionPage>> {
  return read(
    businessPath(
      businessId,
      query({ sort: options.sort, limit: QA_PAGE_SIZE, offset: options.offset }),
    ),
    QaQuestionPageSchema,
  );
}

/**
 * Every page a screen has shown, re-read after a write (P88g's rule for an
 * appended list): the pages in parallel, de-duplicated by id in the order they
 * came, `total` and `hasMore` from the last page. A question that moved between
 * two pages while they were read appears once. Any page refused or missing is
 * the whole list refused or missing — half a list would look like questions
 * that vanished.
 */
export async function qaQuestionsUpTo(
  businessId: string,
  options: { readonly sort: QaSort; readonly pages: number },
): Promise<Read<QaQuestionPage>> {
  const pages = await Promise.all(
    Array.from({ length: Math.max(1, options.pages) }, (_, index) =>
      qaQuestions(businessId, { sort: options.sort, offset: index * QA_PAGE_SIZE }),
    ),
  );
  const items: QaQuestion[] = [];
  const seen = new Set<string>();
  let last: QaQuestionPage | undefined;
  for (const page of pages) {
    if (page === null || 'refused' in page) return page;
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    last = page;
  }
  return last === undefined ? null : { items, total: last.total, hasMore: last.hasMore };
}

/** `GET /qa/questions/:questionId` — one question with **every** answer. */
export async function qaQuestion(questionId: string): Promise<Read<QaQuestion>> {
  return read(`/qa/questions/${encodeURIComponent(questionId)}`, QaQuestionSchema);
}

/* ------------------------------------------------------------------ writes */

/** `POST /businesses/:businessId/qa`. The body is parsed before it leaves. */
export async function askQuestion(businessId: string, body: string): Promise<QaQuestion> {
  const parsed = QaQuestionWriteSchema.parse({ body: body.trim() });
  return api({ method: 'POST', path: businessPath(businessId), body: parsed }, QaQuestionSchema);
}

/** `POST /qa/questions/:questionId/answers` — answers with the whole question. */
export async function answerQuestion(questionId: string, body: string): Promise<QaQuestion> {
  const parsed = QaAnswerWriteSchema.parse({ body: body.trim() });
  return api(
    {
      method: 'POST',
      path: `/qa/questions/${encodeURIComponent(questionId)}/answers`,
      body: parsed,
    },
    QaQuestionSchema,
  );
}

/** `POST /qa/answers/:answerId/helpful` — one route, both directions. */
export async function voteQaAnswer(answerId: string, helpful: boolean): Promise<number> {
  const { helpfulCount } = await api(
    {
      method: 'POST',
      path: `/qa/answers/${encodeURIComponent(answerId)}/helpful`,
      body: { helpful },
    },
    z.object({ helpfulCount: z.int().min(0) }).strict(),
  );
  return helpfulCount;
}

/** `PUT`/`DELETE /qa/questions/:questionId/follow` — 204, so the caller re-reads. */
export async function followQaQuestion(questionId: string, following: boolean): Promise<void> {
  await apiVoid({
    method: following ? 'PUT' : 'DELETE',
    path: `/qa/questions/${encodeURIComponent(questionId)}/follow`,
  });
}

/** A catalogued report reason for `qa`. */
export interface QaReportReason {
  readonly key: string;
  readonly label: string;
  readonly requiresNote: boolean;
}

/**
 * `GET /report-reasons?entityType=qa`. **Ships empty**, and then the form files
 * `other` with a required note (`forumReportNoteRequired`'s rule). A failed read
 * is the same empty list: the note still gets the report through.
 */
export async function qaReportReasons(): Promise<readonly QaReportReason[]> {
  try {
    const { items } = await api(
      { path: `/report-reasons${query({ entityType: 'qa' })}` },
      z
        .object({
          items: z.array(
            z.looseObject({ key: z.string(), label: z.string(), requiresNote: z.boolean() }),
          ),
        })
        .loose(),
    );
    return items.map(({ key, label, requiresNote }) => ({ key, label, requiresNote }));
  } catch {
    return [];
  }
}

/** `POST /qa/questions/:id/reports` or `POST /qa/answers/:id/reports` — to Trust & Safety. */
export async function reportQaPost(
  kind: 'question' | 'answer',
  postId: string,
  input: { readonly reason: string; readonly note: string },
): Promise<{ caseId: string }> {
  const note = input.note.trim();
  return api(
    {
      method: 'POST',
      path: `/qa/${kind === 'question' ? 'questions' : 'answers'}/${encodeURIComponent(postId)}/reports`,
      body: { reason: input.reason, ...(note.length === 0 ? {} : { note }) },
    },
    z.object({ caseId: z.uuid() }).loose(),
  );
}

/** Nothing to show: every way the model can fail, collapsed (`QaAiAnswerSchema`'s rule). */
export const NO_AI_ANSWER: QaAiAnswer = { available: false, answer: null, citations: [] };

/** `POST /businesses/:businessId/qa/ai` — a grounded answer, or {@link NO_AI_ANSWER}. */
export async function askAi(businessId: string, question: string): Promise<QaAiAnswer> {
  const payload = await api(
    { method: 'POST', path: businessPath(businessId, '/ai'), body: { question: question.trim() } },
    z.unknown(),
  );
  const parsed = QaAiAnswerSchema.safeParse(payload);
  return parsed.success ? parsed.data : NO_AI_ANSWER;
}
