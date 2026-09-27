/**
 * The per-category questionnaires (`SVC-1`; feature map §21 row "Request a
 * Quote": "dynamic form builder"; P95 · TASK-095).
 *
 * `GET /admin/services/questionnaires`, most recently edited first. A category
 * with none inherits the nearest active ancestor's, so the list is short by
 * design; opening a category by id is how one is written for the first time.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { Badge, Button, Input } from '@jeiger/ui';
import { z } from 'zod';

import { EditorLink } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { one } from '@/components/pager';
import { DataTable } from '@/components/table';
import { listQuestionnaires } from '@/lib/server/services';

export const metadata: Metadata = { title: 'Questionnaires' };

const PATH = '/services-marketplace/projects/questionnaires';

export default async function QuestionnairesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  // The "Open a category" form is a GET to this page; a well-formed id moves on.
  const asked = z.uuid().safeParse(one((await searchParams)['categoryId'])?.trim());
  if (asked.success) redirect(`${PATH}/${asked.data}` as Route);
  const list = await listQuestionnaires();

  return (
    <>
      <PageHeader
        title="Questionnaires"
        description="What each business category asks a person posting a project. A category without one asks what its nearest active ancestor asks."
      />
      <Panel
        title="Open a category"
        actions={
          <form action={PATH} className="flex items-end gap-2">
            <Input name="categoryId" label="Category id" mono required />
            <Button type="submit" size="sm" variant="secondary">
              Open
            </Button>
          </form>
        }
      >
        <p className="text-sm text-foreground-muted">
          Category ids are on{' '}
          <EditorLink href="/businesses/categories-services-amenities-attributes">
            Businesses ▸ Categories
          </EditorLink>
          .
        </p>
      </Panel>
      <Panel title="Written questionnaires">
        {list.ok ? (
          <DataTable
            caption="Questionnaires, most recently edited first"
            empty="No category has a questionnaire, so every project is asked only for a description."
            columns={[
              { key: 'category', header: 'Category', mono: true },
              { key: 'questions', header: 'Questions', numeric: true },
              { key: 'version', header: 'Version', numeric: true },
              { key: 'active', header: 'State' },
              { key: 'updated', header: 'Edited', mono: true },
            ]}
            rows={list.data.items.map((item) => ({
              key: item.id,
              cells: {
                category: (
                  <Link
                    href={`${PATH}/${item.categoryId}` as Route}
                    className="text-link underline underline-offset-2"
                  >
                    {item.categoryId}
                  </Link>
                ),
                questions: item.questions.length,
                version: item.version,
                active: item.active ? (
                  <Badge size="sm">active</Badge>
                ) : (
                  <span className="text-foreground-subtle">inactive</span>
                ),
                updated: item.updatedAt.slice(0, 16).replace('T', ' '),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={list.reason} />
        )}
      </Panel>
    </>
  );
}
