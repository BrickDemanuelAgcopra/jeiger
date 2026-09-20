/**
 * One thread, with the answer-level decision (`QA-1`, feature map §20, §40).
 *
 * ## It exists because the queue cannot reach an answer
 *
 * `GET /admin/qa/questions` answers questions and their counts and no answers,
 * while `POST /admin/qa/answers/:id/remove` acts on one — so without this page
 * the second decision has no caller, and a complaint about an answer could only
 * be acted on through Trust & Safety's case, which carries the id but not the
 * words around it.
 *
 * ## The thread is read through the *public* route
 *
 * With the operator's own token, so it is the same rows every reader sees —
 * which is what a moderator should be looking at, and needs no second read path
 * over one table. The cost is stated rather than hidden: that route asks
 * `ContentSubjectRegistry.isVisible`, so a question on a listing that is not
 * publicly visible answers 404 here too. The page says that instead of
 * implying the question is gone.
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import Link from 'next/link';

import { CsrfField } from '@/components/csrf-field';
import { QaAnswerRow } from '@/components/qa/qa-rows';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { can } from '@/lib/operator';
import { qaThread } from '@/lib/server/qa';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Q&A thread' };

export default async function QaThreadPage({
  params,
}: {
  readonly params: Promise<{ questionId: string }>;
}): Promise<React.JSX.Element> {
  const { questionId } = await params;
  const [session, thread] = await Promise.all([currentSession(), qaThread(questionId)]);
  const canModerate = session !== undefined && can(session, 'permission.content.moderate');

  return (
    <>
      <PageHeader
        title="Q&A thread"
        description="Every published answer to this question, read as a visitor sees it. Removing one keeps the row and its reason."
      />

      <p className="text-sm">
        <Link href={'/content/q-a' as Route} className="underline underline-offset-4">
          Back to the queue
        </Link>
      </p>

      <Panel title="The question">
        {thread.ok ? (
          <div className="space-y-2">
            <p className="max-w-3xl whitespace-pre-wrap text-sm">
              {thread.data.body ?? 'No body — a tombstone.'}
            </p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 text-xs text-foreground-muted">
              <dt>Question</dt>
              <dd className="font-mono">{thread.data.id}</dd>
              <dt>Listing</dt>
              <dd className="font-mono">{thread.data.businessId}</dd>
              <dt>Asked by</dt>
              <dd>{thread.data.author?.displayName ?? '—'}</dd>
            </dl>
          </div>
        ) : thread.reason === 'not_found' ? (
          <EmptyNotice>
            No such question, or its listing is not publicly visible — this page reads the same
            route a visitor does, so an unpublished listing answers the same 404 to both. The queue
            still carries the row.
          </EmptyNotice>
        ) : (
          <ReadNotice reason={thread.reason} />
        )}
      </Panel>

      <Panel
        title="Answers"
        description="Published answers only; a withdrawn or removed one is absent from this read, exactly as it is from the listing."
      >
        {!thread.ok ? null : thread.data.answers.length === 0 ? (
          <EmptyNotice>Nobody has answered this question.</EmptyNotice>
        ) : (
          <ul>
            {thread.data.answers.map((answer) => (
              <QaAnswerRow
                key={answer.id}
                answer={answer}
                canModerate={canModerate}
                // Back to the queue: the thread page's own form unmounts with
                // the answer it removed, so there is nothing here to return to.
                returnTo="/content/q-a"
                csrfField={<CsrfField />}
              />
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
