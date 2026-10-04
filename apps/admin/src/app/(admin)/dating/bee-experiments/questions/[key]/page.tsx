/**
 * One of Bee's questions (TASK-105d · `DATE-7`): how it reads in each
 * language, the transitions its state allows (publish a draft, retire a live
 * question, delete a draft), and the editor — a draft changes anything, a
 * live question keeps its kind and options, a retired one is read-only.
 */

import type { Metadata } from 'next';

import { BeeQuestionControls } from '@/components/bee/question-controls';
import { BeeQuestionForm } from '@/components/bee/question-form';
import { CsrfField } from '@/components/csrf-field';
import { EditorLink, Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  BEE_KIND_LABELS,
  BEE_OUTCOME_COPY,
  BEE_QUESTIONS_PATH,
  beeOutcomeOf,
  beeQuestionEditable,
} from '@/lib/bee-consoles';
import { can } from '@/lib/operator';
import { beeQuestion } from '@/lib/server/bee';
import { currentSession } from '@/lib/server/roles';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly key: string }>;
}): Promise<Metadata> {
  return { title: decodeURIComponent((await params).key) };
}

export default async function BeeQuestionPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly key: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const key = decodeURIComponent((await params).key);
  const outcome = beeOutcomeOf((await searchParams)['done']);
  const [session, question] = await Promise.all([currentSession(), beeQuestion(key)]);
  const canEdit = can(session, 'permission.catalog.edit');

  const back = (
    <p className="text-sm">
      <EditorLink href={BEE_QUESTIONS_PATH}>Back to the questionnaire</EditorLink>
    </p>
  );

  if (!question.ok) {
    return (
      <>
        <PageHeader title={key} />
        {back}
        {question.reason === 'not_found' ? (
          <EmptyNotice>
            No question is called <Key>{key}</Key>.
          </EmptyNotice>
        ) : (
          <ReadNotice reason={question.reason} />
        )}
      </>
    );
  }
  const current = question.data;

  return (
    <>
      <PageHeader title={current.key} description={current.prompt['en'] ?? undefined} />
      {back}

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {BEE_OUTCOME_COPY[outcome]}
        </output>
      )}

      <Panel title="Question">
        <div className="space-y-4">
          <Facts
            items={[
              ['State', current.state],
              ['Kind', BEE_KIND_LABELS[current.kind]],
              ['Required', current.required ? 'yes' : 'no'],
              ['Position', String(current.position)],
              ...Object.entries(current.prompt).map(
                ([locale, text]) => [`Prompt (${locale})`, text] as const,
              ),
              ['Published', current.publishedAt ?? '—'],
              ['Retired', current.retiredAt ?? '—'],
            ]}
          />
          {current.kind === 'scale' ? null : (
            <DataTable
              caption="Options"
              columns={[
                { key: 'key', header: 'Key', mono: true },
                { key: 'labels', header: 'Labels' },
              ]}
              rows={current.options.map((option) => ({
                key: option.key,
                cells: {
                  key: option.key,
                  labels: Object.entries(option.labels)
                    .map(([locale, label]) => `${locale}: ${label}`)
                    .join(' · '),
                },
              }))}
              empty="No options."
            />
          )}
        </div>
      </Panel>

      <Panel title="Lifecycle" description="draft → live → retired.">
        {canEdit ? (
          <BeeQuestionControls question={current} csrfField={<CsrfField />} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Publishing or retiring a question needs <Key>permission.catalog.edit</Key>, which you do
            not hold.
          </output>
        )}
      </Panel>

      {canEdit && beeQuestionEditable(current.state) ? (
        <Panel
          title="Edit"
          description={
            current.state === 'draft'
              ? 'A draft may change anything.'
              : 'Live: relabel, reorder, add options or change whether it is required. Its kind and existing options stay.'
          }
        >
          <BeeQuestionForm key={current.state} question={current} csrfField={<CsrfField />} />
        </Panel>
      ) : null}
    </>
  );
}
