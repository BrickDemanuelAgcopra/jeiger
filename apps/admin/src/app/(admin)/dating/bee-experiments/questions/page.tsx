/**
 * Dating ▸ Bee/Experiments ▸ Questionnaire — Bee's questionnaire CMS
 * (TASK-105d · `DATE-7`; ADR-161 §4). Every question in every state, in the
 * order it is asked, and a new draft for a `permission.catalog.edit` holder.
 * The reads ask `permission.catalog.read` — the content desk's key, because
 * the questionnaire is catalogue copy — so a Dating reader without it sees
 * the notice, not a broken page.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { BeeQuestionForm } from '@/components/bee/question-form';
import { CsrfField } from '@/components/csrf-field';
import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  BEE_CONSOLE_PATH,
  BEE_KIND_LABELS,
  BEE_OUTCOME_COPY,
  beeOutcomeOf,
  beeQuestionPath,
} from '@/lib/bee-consoles';
import { can } from '@/lib/operator';
import { beeQuestions } from '@/lib/server/bee';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Bee questionnaire' };

export default async function BeeQuestionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const outcome = beeOutcomeOf((await searchParams)['done']);
  const [session, questions] = await Promise.all([currentSession(), beeQuestions()]);
  const canEdit = can(session, 'permission.catalog.edit');

  return (
    <>
      <PageHeader
        title="Bee questionnaire"
        description="What Bee asks instead of a swipe. Choices only — no free text. A draft is asked of nobody; a live question is asked of everyone in the pilot; a retired one is no longer asked or counted."
      />
      <p className="text-sm">
        <EditorLink href={BEE_CONSOLE_PATH}>Back to Bee/Experiments</EditorLink>
      </p>

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {BEE_OUTCOME_COPY[outcome]}
        </output>
      )}

      <Panel title="Questions" description="In the order they are asked.">
        {questions.ok ? (
          <DataTable
            caption="Bee's questions, in order"
            columns={[
              { key: 'position', header: 'Position', numeric: true },
              { key: 'question', header: 'Question' },
              { key: 'kind', header: 'Kind' },
              { key: 'options', header: 'Options', numeric: true },
              { key: 'required', header: 'Required' },
              { key: 'state', header: 'State' },
            ]}
            rows={questions.data.map((question) => ({
              key: question.key,
              cells: {
                position: question.position,
                question: (
                  <Link
                    className="text-link underline underline-offset-2"
                    href={beeQuestionPath(question.key) as Route}
                  >
                    <span className="font-mono">{question.key}</span> —{' '}
                    {question.prompt['en'] ?? Object.values(question.prompt)[0] ?? ''}
                  </Link>
                ),
                kind: BEE_KIND_LABELS[question.kind],
                options: question.kind === 'scale' ? '1–5' : question.options.length,
                required: question.required ? 'yes' : 'no',
                state: (
                  <Badge
                    size="sm"
                    mono
                    tone={
                      question.state === 'live'
                        ? 'success'
                        : question.state === 'draft'
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    {question.state}
                  </Badge>
                ),
              },
            }))}
            empty="No question has been written. Nobody can finish the questionnaire, so Bee proposes nobody."
          />
        ) : (
          <ReadNotice reason={questions.reason} />
        )}
      </Panel>

      <Panel title="New question" description="Saved as a draft. Publish it from its own page.">
        {canEdit ? (
          <BeeQuestionForm csrfField={<CsrfField />} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Writing a question needs <Key>permission.catalog.edit</Key>, which you do not hold.
          </output>
        )}
      </Panel>
    </>
  );
}
