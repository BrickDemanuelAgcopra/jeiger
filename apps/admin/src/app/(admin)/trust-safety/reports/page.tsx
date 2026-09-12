/**
 * Trust & Safety ▸ Reports (`TS-1`, feature map §38, §40).
 *
 * ## A report is not a row anybody works — a case is
 *
 * `POST /reports` routes into a case (`routeCase`), several reports about the
 * same subject fold into one, and `trust.auto_escalate_report_count` raises its
 * priority. There is deliberately no "all reports" list at the API: working a
 * queue of raw reports would mean deciding the same subject five times, which
 * is the failure the case model exists to prevent. So this screen shows the
 * cases **that carry reports**, ordered by how many.
 *
 * ## The other half is the reason catalogue, which is the CMS
 *
 * What somebody may pick when they report something is `catalog_items` under
 * `report_reasons` — copy, localised, ordered, with a `metadata` bag its
 * consuming module interprets. Editing it is the same editor the prompt
 * catalogues use, because it is the same table.
 *
 * The two halves are on one screen because they are one question asked twice:
 * "what are people reporting, and what are we offering them to say".
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';

import { CatalogScreen } from '@/components/profiles/catalog-screen';
import { CaseTable } from '@/components/trust/case-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { listCases } from '@/lib/server/trust';

export const metadata: Metadata = { title: 'Reports' };

export default async function ReportsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const cases = await listCases({ includeClosed: true });

  const reported = cases.ok
    ? cases.data.items
        .filter((row) => row.reportCount > 0)
        .toSorted((left, right) => right.reportCount - left.reportCount)
    : [];

  return (
    <>
      <PageHeader
        title="Reports"
        description="What people are reporting, and what they are offered to say when they do. A report is not worked on its own — several about one subject fold into a single case, which is what stops the same decision being made five times."
      />

      <Panel
        title="Most-reported subjects"
        description="Cases carrying at least one report, by report count. Open one to see the reporters' own words."
      >
        {cases.ok ? (
          <CaseTable
            cases={reported}
            caption="Cases with reports attached, most-reported first."
            empty="Nothing on your desks carries a report. A case can also be opened by the platform rather than by a person, and those are in the moderation queue."
          />
        ) : (
          <ReadNotice reason={cases.reason} />
        )}
      </Panel>

      <Panel title="What a report does">
        <p className="text-sm text-foreground-muted">
          It routes to a desk by <span className="font-mono">trust.routing_rules</span>, folds into
          an existing case for the same subject if there is one, and raises the priority once{' '}
          <span className="font-mono">trust.auto_escalate_report_count</span> is reached. All three
          are configuration rather than code, editable on{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/trust-safety/rules' as Route}
          >
            Trust &amp; Safety ▸ Rules
          </Link>
          . How often one account may report is{' '}
          <span className="font-mono">trust.report_rate_per_day</span>.
        </p>
      </Panel>

      {/*
        A second `PageHeader` would be a second `<h1>`, which is the one thing
        the a11y sweep checks per screen. The catalogue editor's own panels
        carry their headings, so this is the sentence that introduces them.
      */}
      <p className="text-sm text-foreground-muted">
        Below: the reasons somebody picks from when they report something. Copy, localised and
        ordered — a key is stable because filed reports reference it.
      </p>

      <CatalogScreen
        catalog="report_reasons"
        locale={one(params['locale']) ?? 'en'}
        offered={['report_reasons']}
      />
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
