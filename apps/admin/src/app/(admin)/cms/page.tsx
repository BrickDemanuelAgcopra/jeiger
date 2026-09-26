/**
 * CMS (feature map §35, §40; P90c · TASK-090c; ADR-116).
 *
 * The landing page: one row per node, with how many documents each holds and
 * how many of those are live, read from `GET /admin/cms/documents` (one
 * `limit=1` read per filter — the totals are what is wanted). Everything an
 * editor writes has the same life: a draft that reaches no surface, a publish
 * that freezes it into a numbered revision, and a live body every surface
 * reads, dropped from every consumer-web server's cache when it changes.
 *
 * Two things §35 names are not documents here and are linked instead of
 * rebuilt: the masonry's rules (Home Feed ▸ Masonry Rules, HOME-7) and the
 * content catalogues (localised per row since P18).
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import Link from 'next/link';

import { PageHeader, Panel } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import {
  CMS_EDITING_CONSOLES,
  CMS_LOCALIZATION_PATH,
  MASONRY_RULES_PATH,
} from '@/lib/cms-consoles';
import { listCmsDocuments } from '@/lib/server/cms';

export const metadata: Metadata = { title: 'CMS' };

export default async function CmsLandingPage(): Promise<React.JSX.Element> {
  const totals = await Promise.all(
    CMS_EDITING_CONSOLES.map(async (entry) => {
      const [all, live] = await Promise.all([
        listCmsDocuments({ type: entry.type, kinds: entry.kinds, limit: 1 }),
        listCmsDocuments({ type: entry.type, kinds: entry.kinds, status: 'published', limit: 1 }),
      ]);
      return {
        entry,
        all: all.ok ? all.data.total : undefined,
        live: live.ok ? live.data.total : undefined,
      };
    }),
  );

  return (
    <>
      <PageHeader
        title="CMS"
        description="Pages, legal documents, home-page bands, menus, SEO and in-app announcements. A draft reaches no surface; publishing freezes it into a numbered version and tells every consumer-web server to drop its cached copy."
      />
      <Panel title="Documents">
        <DataTable
          caption="CMS documents per console."
          columns={[
            { key: 'console', header: 'Console' },
            { key: 'all', header: 'Documents', numeric: true },
            { key: 'live', header: 'Live', numeric: true },
          ]}
          rows={totals.map(({ entry, all, live }) => ({
            key: entry.path,
            cells: {
              console: (
                <Link className="underline" href={entry.path as Route}>
                  {entry.label}
                </Link>
              ),
              all: all ?? <Dash />,
              live: live ?? <Dash />,
            },
          }))}
          empty="No console is configured."
        />
        {totals.some(({ all }) => all === undefined) ? (
          <p className="pt-2 text-sm text-foreground-muted">
            A dash is a count that could not be read, not a zero.
          </p>
        ) : null}
      </Panel>
      <Panel title="Edited elsewhere">
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>
            The masonry feed&apos;s rules are{' '}
            <Link className="underline" href={MASONRY_RULES_PATH as Route}>
              Home Feed ▸ Masonry Rules
            </Link>
            .
          </li>
          <li>
            Every document&apos;s language coverage, and where the content catalogues are
            translated, is{' '}
            <Link className="underline" href={CMS_LOCALIZATION_PATH as Route}>
              CMS ▸ Localization
            </Link>
            .
          </li>
        </ul>
      </Panel>
    </>
  );
}
