/**
 * One service project and every lead it went to (`SVC-1`; P95 · TASK-095).
 *
 * `GET /admin/services/projects/:projectId`. The answers are shown against the
 * questions the project **froze** when it was written, so a questionnaire
 * edited since cannot change what an answer meant. The exact coordinates are
 * on the wire and deliberately not drawn: the label is what the person chose
 * to tell a business, and an operator reading this needs no more.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Badge, formatMoney } from '@jeiger/ui';
import { z } from 'zod';

import { EditorLink, Facts } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import { quotePriceText } from '@/lib/services-consoles';
import { projectDetail } from '@/lib/server/services';

export const metadata: Metadata = { title: 'Project' };

export default async function ProjectPage({
  params,
}: {
  readonly params: Promise<{ readonly projectId: string }>;
}): Promise<React.JSX.Element> {
  const { projectId } = await params;
  if (!z.uuid().safeParse(projectId).success) notFound();
  const detail = await projectDetail(projectId);
  if (!detail.ok && detail.reason === 'not_found') notFound();

  if (!detail.ok) {
    return (
      <>
        <PageHeader title="Project" />
        <Panel title="Project">
          <ReadNotice reason={detail.reason} />
        </Panel>
      </>
    );
  }
  const { project, leads } = detail.data;

  return (
    <>
      <PageHeader title={project.title} description={project.description} />

      <Panel title="The project">
        <Facts
          items={[
            ['Status', project.status],
            ['Category', project.categoryId],
            ['Where', project.locationLabel],
            [
              'Timing',
              project.desiredDate === null
                ? project.timing
                : `${project.timing} · ${project.desiredDate}`,
            ],
            ['Nearby Jobs', project.nearbyOptIn ? 'offered to businesses nearby' : 'not offered'],
            ['Opened', project.openedAt ?? '—'],
            ['Expires', project.expiresAt ?? '—'],
            ['Closed', project.closedAt ?? '—'],
          ]}
        />
        <p className="pt-3 text-sm">
          <EditorLink href="/services-marketplace/projects">All projects</EditorLink>
        </p>
      </Panel>

      <Panel
        title="Answers"
        description="Against the questions as they were when the project was written."
      >
        <DataTable
          caption="The questions this project was asked and its answers"
          empty="This category asked nothing beyond the description."
          columns={[
            { key: 'question', header: 'Question' },
            { key: 'answer', header: 'Answer' },
          ]}
          rows={project.questions.map((question) => ({
            key: question.key,
            cells: {
              question: question.label,
              answer:
                project.answers[question.key] === undefined ? (
                  <Dash />
                ) : (
                  <span className="font-mono text-xs">
                    {JSON.stringify(project.answers[question.key])}
                  </span>
                ),
            },
          }))}
        />
      </Panel>

      <Panel
        title="Leads and quotes"
        description="Every business this project went to, and what it answered."
      >
        <DataTable
          caption="The leads this project was sent as"
          empty="This project has not been sent to any business."
          columns={[
            { key: 'business', header: 'Business' },
            { key: 'source', header: 'How', mono: true },
            { key: 'status', header: 'Status' },
            { key: 'quote', header: 'Quote', numeric: true },
            { key: 'responded', header: 'First response', mono: true },
          ]}
          rows={leads.map((lead) => ({
            key: lead.id,
            cells: {
              business: lead.businessName ?? (
                <span className="font-mono text-xs">{lead.businessId}</span>
              ),
              source: lead.source,
              status: (
                <Badge mono size="sm">
                  {lead.status}
                </Badge>
              ),
              quote: lead.quote === null ? <Dash /> : quotePriceText(lead.quote, formatMoney),
              responded: lead.firstResponseAt?.slice(0, 16).replace('T', ' ') ?? <Dash />,
            },
          }))}
        />
      </Panel>
    </>
  );
}
