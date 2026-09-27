/**
 * One category's questionnaire, read and written (`SVC-1`; P95 · TASK-095).
 *
 * `GET` answers `{ questionnaire: null }` for a category that has none of its
 * own — it inherits — and the editor then starts empty. Writing asks
 * `permission.services.manage` (the Super Admin alone, PRD §12 q531); anybody
 * holding `…read` sees the questions and no form.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';

import { CsrfField } from '@/components/csrf-field';
import { EditorLink, Facts, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { QuestionnaireForm } from '@/components/services/questionnaire-form';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { questionnaireFor } from '@/lib/server/services';

export const metadata: Metadata = { title: 'Questionnaire' };

export default async function QuestionnairePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly categoryId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { categoryId } = await params;
  if (!z.uuid().safeParse(categoryId).success) notFound();
  const saved = (await searchParams)['done'] === 'saved';
  const [session, read] = await Promise.all([currentSession(), questionnaireFor(categoryId)]);
  const current = read.ok ? read.data.questionnaire : null;

  return (
    <>
      <PageHeader
        title="Questionnaire"
        description={`What category ${categoryId} asks a person posting a project.`}
      />
      {saved ? <output className="block text-sm text-success">Saved.</output> : null}

      <Panel title="In force">
        {read.ok ? (
          current === null ? (
            <p className="text-sm text-foreground-muted">
              This category has no questionnaire of its own, so it asks what its nearest active
              ancestor asks — or only for a description.
            </p>
          ) : (
            <Facts
              items={[
                ['Version', String(current.version)],
                ['State', current.active ? 'active' : 'inactive — skipped, the ancestor’s applies'],
                ['Questions', current.questions.map((question) => question.key).join(', ') || '—'],
                ['Edited', current.updatedAt],
              ]}
            />
          )
        ) : (
          <ReadNotice reason={read.reason} />
        )}
        <p className="pt-3 text-sm">
          <EditorLink href="/services-marketplace/projects/questionnaires">
            All questionnaires
          </EditorLink>
        </p>
      </Panel>

      {read.ok && can(session, 'permission.services.manage') ? (
        <Panel
          title="Edit"
          description="Saving bumps the version and is recorded in the audit log. A project already posted keeps the questions it was written against."
        >
          <QuestionnaireForm
            key={current?.version ?? 0}
            csrfField={<CsrfField />}
            categoryId={categoryId}
            questions={current?.questions ?? []}
            active={current?.active ?? true}
          />
        </Panel>
      ) : (
        <p className="text-sm text-foreground-muted">
          Writing a questionnaire needs <Key>permission.services.manage</Key>.
        </p>
      )}
    </>
  );
}
