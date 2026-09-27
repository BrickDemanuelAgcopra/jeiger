/**
 * Services Marketplace ▸ Projects (`SVC-1`; feature map §21 rows "Request a
 * Quote" and "Project lifecycle"; P95 · TASK-095).
 *
 * Every project, newest first, filtered by status and category. Read-only: a
 * project moves under its owner's lock (`canTransitionServiceProject`) and no
 * document names an operator decision over one. The questionnaires each
 * category asks are the one thing here the Super Admin writes, on their own
 * page.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input, Select, formatMoney } from '@jeiger/ui';
import { SERVICE_PROJECT_STATUSES } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EditorLink } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one } from '@/components/pager';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { offsetOf } from '@/lib/page-queues';
import { can } from '@/lib/operator';
import { SERVICES_CONSOLES } from '@/lib/services-consoles';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';
import { listProjects, SERVICES_PAGE_SIZE } from '@/lib/server/services';

export const metadata: Metadata = { title: 'Projects' };

const PATH = '/services-marketplace/projects';

export default async function ProjectsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = SERVICE_PROJECT_STATUSES.find((value) => value === one(params['status']));
  const categoryId = one(params['categoryId'])?.trim() || undefined;
  const offset = offsetOf(one(params['offset']));

  const [session, projects, settings] = await Promise.all([
    currentSession(),
    listProjects({ status, categoryId, offset }),
    listConfig(),
  ]);

  return (
    <>
      <PageHeader
        title="Projects"
        description="What people asked businesses to quote for, newest first. Read-only: a project belongs to the person who posted it."
      />

      <Panel
        title="Projects"
        description={
          projects.ok
            ? pageSummary(projects.data.items.length, projects.data.total, 'projects')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...SERVICE_PROJECT_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Input name="categoryId" label="Category" defaultValue={categoryId ?? ''} mono />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {projects.ok ? (
          <>
            <DataTable
              caption="Service projects, newest first"
              empty={
                status === undefined && categoryId === undefined
                  ? 'Nobody has posted a project yet.'
                  : 'No project matched that filter.'
              }
              columns={[
                { key: 'title', header: 'Project' },
                { key: 'status', header: 'Status' },
                { key: 'where', header: 'Where' },
                { key: 'budget', header: 'Budget', numeric: true },
                { key: 'leads', header: 'Leads', numeric: true },
                { key: 'created', header: 'Posted', mono: true },
              ]}
              rows={projects.data.items.map((project) => ({
                key: project.id,
                cells: {
                  title: (
                    <Link
                      href={`${PATH}/${project.id}` as Route}
                      className="text-link underline underline-offset-2"
                    >
                      {project.title}
                    </Link>
                  ),
                  status: (
                    <Badge mono size="sm">
                      {project.status}
                    </Badge>
                  ),
                  where: project.locationLabel,
                  budget:
                    project.budget === null ? (
                      <Dash />
                    ) : (
                      `${project.budget.minMinor === null ? '…' : formatMoney(project.budget.minMinor, project.budget.currency)} – ${project.budget.maxMinor === null ? '…' : formatMoney(project.budget.maxMinor, project.budget.currency)}`
                    ),
                  leads: project.leadCount,
                  created: project.createdAt.slice(0, 16).replace('T', ' '),
                },
              }))}
            />
            <Pager
              path={PATH}
              params={{ status, categoryId }}
              offset={offset}
              shown={projects.data.items.length}
              total={projects.data.total}
              pageSize={SERVICES_PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={projects.reason} />
        )}
      </Panel>

      <Panel title="What a category asks">
        <p className="text-sm text-foreground-muted">
          Each business category may carry a questionnaire; a project is asked the most specific
          active one on its category&rsquo;s path, and keeps the questions it was written against.
          They are edited at <EditorLink href={`${PATH}/questionnaires`}>Questionnaires</EditorLink>
          . The AI service suggestion that proposes a category from a description is the prompt
          named below.
        </p>
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={SERVICES_CONSOLES.projects.keys}
        emptyMessage="The suggestion rows are not in the catalogue this API serves."
      />
    </>
  );
}
