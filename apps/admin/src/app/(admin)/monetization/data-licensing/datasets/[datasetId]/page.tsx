/**
 * One dataset (TASK-106m · `MON-3`; ADR-165): its definition, the preview of
 * what a release made now would hold (k, rows, withheld cells — never the
 * rows), publish/retire from `datasetTransition`, and a draft's rewrite.
 *
 * The preview's 503 arrives reasonless (q680), so it is worded from what the
 * page read itself: `data_licensing.k_min` unwritten, or the source not
 * registered in the API process.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { DatasetControls, DatasetForm } from '@/components/data-licensing/forms';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { instantText, listHref } from '@/lib/certified-partner-consoles';
import {
  DATASET_STATUS_TONES,
  DATA_LICENSING_OUTCOMES,
  DATA_LICENSING_PATH,
  LICENCES_PATH,
  dataLicensingOutcomeOf,
  datasetEditable,
} from '@/lib/data-licensing-consoles';
import { can } from '@/lib/operator';
import { listConfig, valueAt } from '@/lib/server/config';
import { getDataset, listSources, previewDataset } from '@/lib/server/data-licensing';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Dataset' };

function noManage(what: string): React.JSX.Element {
  return (
    <output className="block text-sm text-foreground-muted">
      {what} needs <Key>permission.finance.manage</Key>, which you do not hold.
    </output>
  );
}

export default async function DatasetPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly datasetId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const datasetId = decodeURIComponent((await params).datasetId);
  const outcome = dataLicensingOutcomeOf((await searchParams)['done']);
  if (!IdSchema.safeParse(datasetId).success) {
    return (
      <>
        <PageHeader title="Dataset" />
        <EmptyNotice>That is not a dataset id.</EmptyNotice>
      </>
    );
  }

  const [session, dataset, sources, preview, settings] = await Promise.all([
    currentSession(),
    getDataset(datasetId),
    listSources(),
    previewDataset(datasetId),
    listConfig(),
  ]);
  const canManage = can(session, 'permission.finance.manage');

  if (!dataset.ok) {
    return (
      <>
        <PageHeader title="Dataset" />
        {dataset.reason === 'not_found' ? (
          <EmptyNotice>
            No dataset has that id.{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={DATA_LICENSING_PATH as Route}
            >
              Back to Data Licensing
            </Link>
          </EmptyNotice>
        ) : (
          <ReadNotice reason={dataset.reason} />
        )}
      </>
    );
  }
  const current = dataset.data;
  const kMinSetting = settings.ok
    ? settings.data.find((entry) => entry.key === 'data_licensing.k_min')
    : undefined;
  const kMinWritten =
    kMinSetting === undefined ? null : typeof valueAt(kMinSetting, 'global').value === 'number';
  const sourceRegistered = sources.ok
    ? sources.data.some((source) => source.key === current.source)
    : null;

  return (
    <>
      <PageHeader title={current.title} description={current.description} />
      <p className="text-sm">
        <Link
          className="text-link underline underline-offset-2"
          href={DATA_LICENSING_PATH as Route}
        >
          Back to Data Licensing
        </Link>
      </p>

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {DATA_LICENSING_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="Definition">
        <div className="mb-3">
          <Badge size="sm" mono tone={DATASET_STATUS_TONES[current.status]}>
            {current.status}
          </Badge>
        </div>
        <Facts
          items={[
            ['Dataset id', current.id],
            ['Key', current.key],
            ['Source', current.source],
            ['Dimensions', current.dimensions.join(', ')],
            ['Measures', current.measures.length === 0 ? '—' : current.measures.join(', ')],
            ['k', String(current.k)],
            ['Published', instantText(current.publishedAt)],
            ['Retired', instantText(current.retiredAt)],
            ['Updated', instantText(current.updatedAt)],
          ]}
        />
        <p className="mt-3 text-sm">
          <Link
            className="text-link underline underline-offset-2"
            href={listHref(LICENCES_PATH, { datasetId: current.id }) as Route}
          >
            Requests and licences for this dataset
          </Link>
        </p>
      </Panel>

      <Panel
        title="What a release holds"
        description="Every released row carries its dimensions, a subjects column counting distinct people, and its measures. Never a subject id."
      >
        <DataTable
          caption="Release columns"
          columns={[
            { key: 'name', header: 'Column', mono: true },
            { key: 'role', header: 'Role' },
          ]}
          rows={current.columns.map((column) => ({
            key: column.name,
            cells: { name: column.name, role: column.role },
          }))}
          empty="No column."
        />
      </Panel>

      <Panel
        title="Preview"
        description="A release made now, counted but not kept: GET /admin/datasets/:id/preview. It reads the whole source, so it may take a moment."
      >
        {preview.ok ? (
          <Facts
            items={[
              ['k in force', String(preview.data.k)],
              ['Consent basis', preview.data.basis],
              ['Rows released', String(preview.data.rowCount)],
              ['Cells withheld (fewer than k people)', String(preview.data.suppressedCells)],
            ]}
          />
        ) : preview.status === 503 ? (
          <p className="text-sm text-warning">
            {kMinWritten === false ? (
              <>
                <Key>data_licensing.k_min</Key> is not written, so nothing can be previewed or
                released. Write it above on Data Licensing.
              </>
            ) : sourceRegistered === false ? (
              <>
                The source <span className="font-mono">{current.source}</span> is not registered in
                this API process, so nothing can be read from it.
              </>
            ) : (
              'The API could not make a preview just now (503).'
            )}
          </p>
        ) : preview.reason === 'too_large' ? (
          <p className="text-sm text-warning">
            {preview.message ?? 'A release would be too large.'}
          </p>
        ) : (
          <p className="text-sm text-foreground-muted">
            {preview.message ?? 'The preview could not be read.'}
          </p>
        )}
      </Panel>

      <Panel
        title="Lifecycle"
        description="draft → published → retired; a draft may also be retired."
      >
        {canManage ? (
          <DatasetControls dataset={current} csrfField={<CsrfField />} />
        ) : (
          noManage('Publishing or retiring a dataset')
        )}
      </Panel>

      {canManage && datasetEditable(current.status) ? (
        <Panel
          title="Edit"
          description="A draft may change anything; the definition freezes when it is published."
        >
          {sources.ok ? (
            <DatasetForm
              key={current.status}
              dataset={current}
              sources={sources.data}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={sources.reason} />
          )}
        </Panel>
      ) : null}
    </>
  );
}
