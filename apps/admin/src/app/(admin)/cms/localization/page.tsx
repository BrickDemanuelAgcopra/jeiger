/**
 * CMS ▸ Localization (feature map §35 row 4, §40; P90c · TASK-090c).
 *
 * Not an editor: every CMS document is localised inside its own editor (a
 * language tab per locale), and the content catalogues — prompts, interests,
 * Opening Moves, report reasons, statuses — are localised **per row** since
 * P18, on their own screens. This page is the coverage view P90 put `locales`
 * on the console list for: which languages each document's draft carries, and
 * which lack the platform's default (such a draft cannot be published —
 * `cmsMissingLocale` — and a reader of any language falls back to it).
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import Link from 'next/link';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import {
  CATALOG_SCREENS,
  CMS_KEY_LABELS,
  CMS_STATUS_LABELS,
  cmsConsoleOf,
  cmsDocumentPath,
} from '@/lib/cms-consoles';
import { defaultLanguage, listCmsDocuments } from '@/lib/server/cms';

export const metadata: Metadata = { title: 'CMS · Localization' };

/** The API's page ceiling (`MAX_PAGE_SIZE`). */
const COVERAGE_PAGE = 100;

export default async function CmsLocalizationPage(): Promise<React.JSX.Element> {
  const [list, locale] = await Promise.all([
    listCmsDocuments({ limit: COVERAGE_PAGE }),
    defaultLanguage(),
  ]);

  return (
    <>
      <PageHeader
        title="Localization"
        description="Which languages each CMS document's draft carries. A document is translated in its own editor; a document missing the platform's default language cannot be published."
      />
      <Panel
        title="Document coverage"
        description={
          locale === undefined
            ? 'The platform default language could not be read.'
            : `The platform's default language is ${locale}.`
        }
      >
        {list.ok ? (
          <>
            <DataTable
              caption="CMS documents and the languages their drafts carry."
              columns={[
                { key: 'document', header: 'Document' },
                { key: 'type', header: 'Type', mono: true },
                { key: 'status', header: 'Status' },
                { key: 'locales', header: 'Languages', mono: true },
                { key: 'default', header: 'Default language' },
              ]}
              rows={list.data.items.map((item) => {
                const home = cmsConsoleOf(item.type, item.kind);
                const label = CMS_KEY_LABELS[item.key] ?? item.key;
                return {
                  key: item.id,
                  cells: {
                    document:
                      home === undefined ? (
                        label
                      ) : (
                        <Link className="underline" href={cmsDocumentPath(home, item.id) as Route}>
                          {label}
                        </Link>
                      ),
                    type: item.type,
                    status: CMS_STATUS_LABELS[item.status],
                    locales: item.locales.length === 0 ? <Dash /> : item.locales.join(', '),
                    default:
                      locale === undefined ? (
                        <Dash />
                      ) : item.locales.includes(locale) ? (
                        'Written'
                      ) : (
                        <span className="text-danger">Missing — cannot publish</span>
                      ),
                  },
                };
              })}
              empty="No CMS document has been written yet."
            />
            <p className="pt-2 text-xs text-foreground-muted">
              {pageSummary(list.data.items.length, list.data.total, 'documents')} A menu&apos;s
              languages are those any of its items is labelled in; publishing checks every item.
            </p>
          </>
        ) : (
          <ReadNotice reason={list.reason} />
        )}
      </Panel>
      <Panel
        title="Content catalogues"
        description="Prompts, interests, Opening Moves, the Question Game, report reasons and statuses (§35 row 4) are translated one row per language on the screens that own each catalogue."
      >
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {CATALOG_SCREENS.map((screen) => (
            <li key={screen.path}>
              <Link className="underline" href={screen.path as Route}>
                {screen.label}
              </Link>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}
