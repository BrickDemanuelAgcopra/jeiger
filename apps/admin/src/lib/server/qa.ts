import 'server-only';

/**
 * Content ▸ Q&A's reads (`QA-1`, feature map §20, §40 · P83d).
 *
 * ## The queue is every status, and that is the point
 *
 * `GET /admin/qa/questions` is unfiltered by status on purpose: `removed` is
 * the appeal list and `deleted` is what a reader withdrew, and a moderator
 * looking at a complaint needs both. The screen narrows it with a query rather
 * than hiding anything by default.
 *
 * ## The thread is read through the *public* route
 *
 * `GET /admin/qa/questions` answers questions and their counts and no answers,
 * so there is no admin read that reaches an individual answer — which is what
 * `POST /admin/qa/answers/:id/remove` acts on. Rather than add one, the detail
 * screen reads `GET /qa/questions/:id` with the operator's own token: that is
 * the same rows every reader sees, which is the right thing for a moderator to
 * be looking at, and it needs no second read path over one table.
 *
 * The cost is stated rather than hidden: the public route asks
 * `ContentSubjectRegistry.isVisible`, so a question on a listing that is not
 * publicly visible answers 404 here too, and the detail screen says so instead
 * of pretending the question is gone.
 */

import { QaQuestionSchema, type CommunityPostStatus, type QaQuestion } from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export const QA_PAGE_SIZE = 25;

/** `AdminQaQuestionResponse`, which is a Nest DTO this app cannot import. */
export interface AdminQaQuestion {
  readonly id: string;
  readonly businessId: string;
  readonly authorId: string | null;
  readonly body: string | null;
  readonly status: CommunityPostStatus;
  readonly answerCount: number;
  readonly removalReason: string | null;
  readonly createdAt: string;
}

export interface AdminQaList {
  readonly items: readonly AdminQaQuestion[];
  readonly total: number;
}

/** The rules behind Q&A, resolved, and where each one is edited. */
export interface AdminQaSettings {
  readonly enabledCategories: readonly string[];
  readonly limits: {
    readonly questionsPerDay: number;
    readonly answersPerDay: number;
    readonly questionMax: number;
    readonly answerMax: number;
    readonly answersPerQuestion: number;
  };
  readonly ragPromptKey: string;
  readonly ragTimeoutMs: number;
  readonly ragGrounding: {
    readonly reviews: number;
    readonly answers: number;
    readonly excerpt: number;
  };
  readonly flagKeys: readonly string[];
  readonly editors: Readonly<Record<string, string>>;
}

export async function listQuestions(query: {
  readonly businessId?: string | undefined;
  readonly status?: readonly CommunityPostStatus[];
  readonly offset?: number;
}): Promise<ReadResult<AdminQaList>> {
  const base = queryString({
    businessId: query.businessId,
    limit: QA_PAGE_SIZE,
    offset: query.offset ?? 0,
  });
  /*
   * `status` is repeated rather than joined: the API's DTO wraps a scalar into
   * an array (P55) and splits nothing, so `?status=removed,deleted` would
   * arrive as one unrecognised value and be refused.
   */
  const repeated = (query.status ?? [])
    .map((status) => `status=${encodeURIComponent(status)}`)
    .join('&');

  return readApi<AdminQaList>(`/admin/qa/questions${base}${repeated === '' ? '' : `&${repeated}`}`);
}

export async function qaSettings(): Promise<ReadResult<AdminQaSettings>> {
  return readApi<AdminQaSettings>('/admin/qa/settings');
}

/** One thread, read as a reader sees it — see the header for why. */
export async function qaThread(questionId: string): Promise<ReadResult<QaQuestion>> {
  const result = await readApi<unknown>(`/qa/questions/${encodeURIComponent(questionId)}`);
  if (!result.ok) return result;
  const parsed = QaQuestionSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}
