/**
 * A §40 Analytics page: one row of `ANALYTICS_CONSOLES` read and drawn
 * (P89 · TASK-089c). Each route file under `/analytics` is this, named.
 *
 * `?days=` picks a preset (anything else is the 30-day default) and
 * `?subjectId=` narrows the Business and Organizer consoles — a value that is
 * not a uuid is ignored rather than sent, because the API would 400 it and the
 * page would lose every figure over a typo.
 */

import { IdSchema, analyticsRangeOf, analyticsRangePresetOf } from '@jeiger/contracts';

import {
  AnalyticsFigures,
  AnalyticsRangeLinks,
  ExportLink,
  SubjectForm,
  TopListPanel,
} from '@/components/analytics/analytics-console';
import { PageHeader } from '@/components/panel';
import type { AnalyticsConsole } from '@/lib/analytics-consoles';
import { adminDashboard, topSubjects } from '@/lib/server/analytics';

type SearchParams = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export async function AnalyticsConsolePage({
  entry,
  path,
  searchParams,
  headed = true,
}: {
  readonly entry: AnalyticsConsole;
  readonly path: string;
  readonly searchParams: SearchParams;
  /** False where the console is a section of another page (Home Feed ▸ Card Actions). */
  readonly headed?: boolean;
}): Promise<React.JSX.Element> {
  const preset = analyticsRangePresetOf(searchParams['days']);
  const range = analyticsRangeOf(preset, new Date());
  const asked = one(searchParams['subjectId'])?.trim();
  const subjectId =
    entry.subject !== undefined && asked !== undefined && IdSchema.safeParse(asked).success
      ? asked
      : undefined;

  const [figures, tops] = await Promise.all([
    adminDashboard(entry.dashboard, range, subjectId),
    Promise.all(entry.top.map(async (list) => topSubjects(list, range))),
  ]);

  const narrowPath =
    entry.subject === undefined
      ? undefined
      : (id: string): string =>
          `${path}?${new URLSearchParams({ days: String(preset), subjectId: id }).toString()}`;

  const controls = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <AnalyticsRangeLinks path={path} preset={preset} subjectId={subjectId} />
      <div className="flex flex-wrap items-end gap-4">
        {entry.subject === undefined ? null : (
          <SubjectForm kind={entry.subject} preset={preset} subjectId={subjectId} />
        )}
        <ExportLink console={entry} range={range} subjectId={subjectId} />
      </div>
    </div>
  );

  return (
    <>
      {headed ? (
        <PageHeader title={entry.label} description={entry.description} />
      ) : (
        <header className="space-y-1">
          <h2 className="type-h3">Over time</h2>
          <p className="max-w-3xl text-sm text-foreground-muted">{entry.description}</p>
        </header>
      )}
      {controls}
      <AnalyticsFigures read={figures} />
      {entry.top.length === 0 ? null : (
        <div className="grid gap-4 lg:grid-cols-2">
          {entry.top.map((list, index) => {
            const read = tops[index];
            return read === undefined ? null : (
              <TopListPanel
                key={`${list.metric}:${list.subjectType}`}
                list={list}
                read={read}
                narrowPath={list.subjectType === entry.subject ? narrowPath : undefined}
              />
            );
          })}
        </div>
      )}
    </>
  );
}
