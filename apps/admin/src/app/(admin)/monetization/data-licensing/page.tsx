/**
 * Monetization ▸ Data Licensing (TASK-106m · `MON-3`; feature map §39 "Data
 * licensing", §40; ADR-165). Replaces the TASK-106m placeholder.
 *
 * - **The rules** — `data_licensing.k_min` (no default: nothing is released
 *   until it is written) and `data_licensing.consent_basis`, explained in
 *   words and edited through the config editor (`permission.config.edit`);
 *   the `data_licensing` flag, asked when a business requests or JEIGER
 *   offers.
 * - **Sources** — what each module offers and who one person in it is.
 * - **The catalogue** — datasets by status (keyset First/Next), each opening
 *   its page (definition, preview, publish/retire, a draft's edit).
 * - **Licences** — the queues, a page of their own.
 * - **New dataset** — for a `permission.finance.manage` holder.
 *
 * Every read asks `permission.plan.read` (PRD §12 q1121).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button } from '@jeiger/ui';
import { DATASET_STATUSES, type DataLicensingConsentBasis } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { SettingsScreen } from '@/components/config/settings-screen';
import { CsrfField } from '@/components/csrf-field';
import { DatasetForm } from '@/components/data-licensing/forms';
import { Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FilterSelect } from '@/components/partners/filter-select';
import { DataTable } from '@/components/table';
import { instantText, listHref } from '@/lib/certified-partner-consoles';
import {
  CONSENT_BASIS_TEXT,
  DATASET_STATUS_TONES,
  DATA_LICENSING_CONSOLE,
  DATA_LICENSING_OUTCOMES,
  DATA_LICENSING_PATH,
  INVOICES_PATH,
  LICENCES_PATH,
  dataLicensingOutcomeOf,
  datasetFilterOf,
  datasetPath,
  kMinText,
} from '@/lib/data-licensing-consoles';
import { can } from '@/lib/operator';
import { listConfig, valueAt } from '@/lib/server/config';
import { listDatasets, listSources } from '@/lib/server/data-licensing';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Data Licensing' };

const QUEUES: readonly {
  readonly status?: string;
  readonly label: string;
  readonly what: string;
}[] = [
  { status: 'requested', label: 'Requests', what: 'A business asked; offer terms or decline.' },
  { status: 'offered', label: 'Offers', what: 'Terms sent, waiting for the business to accept.' },
  { status: 'active', label: 'Active licences', what: 'Releases are made; terminate ends one.' },
  { label: 'Every licence', what: 'Every status, newest first.' },
];

export default async function DataLicensingPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const outcome = dataLicensingOutcomeOf(params['done']);
  const filter = datasetFilterOf(params);
  const [session, sources, datasets, settings] = await Promise.all([
    currentSession(),
    listSources(),
    listDatasets(filter),
    listConfig(),
  ]);
  const canManage = can(session, 'permission.finance.manage');
  const globalValue = (key: string): unknown => {
    const setting = settings.ok ? settings.data.find((entry) => entry.key === key) : undefined;
    return setting === undefined ? undefined : valueAt(setting, 'global').value;
  };
  const kMin = globalValue('data_licensing.k_min');
  const basisValue = globalValue('data_licensing.consent_basis');
  const basis: DataLicensingConsentBasis | null =
    basisValue === 'opt_in' || basisValue === 'opt_out' ? basisValue : null;

  return (
    <>
      <PageHeader
        title="Data Licensing"
        description="Businesses license anonymised datasets — counts of distinct people per cell, never a row about anybody. A cell with fewer people than k is withheld whole, and only people the consent rule counts are in it."
      />

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {DATA_LICENSING_OUTCOMES[outcome]}
        </output>
      )}

      <Panel
        title="The rules"
        description="Two config rows decide what any release may hold. Neither is a number in code."
      >
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          <li>
            <Key>data_licensing.k_min</Key> —{' '}
            {settings.ok ? kMinText(kMin) : 'could not be read here.'}
          </li>
          <li>
            <Key>data_licensing.consent_basis</Key> —{' '}
            {!settings.ok
              ? 'could not be read here.'
              : basis === null
                ? 'holds a value this console does not know.'
                : `${basis}: ${CONSENT_BASIS_TEXT[basis]}`}{' '}
            A person answers on Settings ▸ Privacy, on the web or the phone.
          </li>
          <li>
            The <Key>data_licensing</Key> flag is asked when a business requests a dataset and when
            terms are offered. Releases of a licence already active are not gated.
          </li>
          <li>
            The price on a licence is what the business agrees to pay, charged to the card of
            whoever accepted it: an export once, a feed for each week or month it runs. A period is
            delivered only once paid; a declined invoice holds every release until it is paid.
          </li>
        </ul>
      </Panel>
      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={DATA_LICENSING_CONSOLE.keys}
        emptyMessage="The data licensing rows are not in the catalogue this API serves."
      />

      <Panel
        title="Sources"
        description="What each module offers to the catalogue. A source declares no identifier, so no dataset can select one. GET /admin/dataset-sources."
      >
        {sources.ok ? (
          <DataTable
            caption="Dataset sources"
            columns={[
              { key: 'source', header: 'Source' },
              { key: 'subject', header: 'One person is' },
              { key: 'dimensions', header: 'Dimensions', mono: true },
              { key: 'measures', header: 'Measures', mono: true },
            ]}
            rows={sources.data.map((source) => ({
              key: source.key,
              cells: {
                source: (
                  <>
                    {source.title}{' '}
                    <span className="font-mono text-foreground-muted">({source.key})</span>
                  </>
                ),
                subject: source.subject,
                dimensions: source.columns
                  .filter((column) => column.role === 'dimension')
                  .map((column) => column.name)
                  .join(', '),
                measures:
                  source.columns
                    .filter((column) => column.role === 'measure')
                    .map((column) => column.name)
                    .join(', ') || '—',
              },
            }))}
            empty="No source is registered in this API process, so no dataset can be defined."
          />
        ) : (
          <ReadNotice reason={sources.reason} />
        )}
      </Panel>

      <Panel title="Catalogue" description="Newest first. GET /admin/datasets.">
        <form
          method="get"
          action={DATA_LICENSING_PATH}
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="Filter datasets"
        >
          <FilterSelect
            id="filter-status"
            name="status"
            label="Status"
            value={filter.status}
            any="every status"
            options={DATASET_STATUSES.map((status) => ({ value: status, label: status }))}
          />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {datasets.ok ? (
          <>
            <DataTable
              caption="Datasets, newest first"
              columns={[
                { key: 'title', header: 'Dataset' },
                { key: 'key', header: 'Key', mono: true },
                { key: 'status', header: 'Status' },
                { key: 'source', header: 'Source', mono: true },
                { key: 'k', header: 'k', numeric: true },
                { key: 'updated', header: 'Updated', mono: true },
              ]}
              rows={datasets.data.items.map((dataset) => ({
                key: dataset.id,
                cells: {
                  title: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={datasetPath(dataset.id) as Route}
                    >
                      {dataset.title}
                    </Link>
                  ),
                  key: dataset.key,
                  status: (
                    <Badge size="sm" mono tone={DATASET_STATUS_TONES[dataset.status]}>
                      {dataset.status}
                    </Badge>
                  ),
                  source: dataset.source,
                  k: dataset.k,
                  updated: instantText(dataset.updatedAt),
                },
              }))}
              empty={
                filter.status === undefined
                  ? 'No dataset is defined. Define one below.'
                  : 'No dataset matches.'
              }
            />
            <KeysetPager
              path={DATA_LICENSING_PATH}
              filter={{ status: filter.status }}
              after={filter.after}
              nextAfter={datasets.data.nextAfter}
            />
          </>
        ) : (
          <ReadNotice reason={datasets.reason} />
        )}
      </Panel>

      <Panel title="Licences">
        <ul className="space-y-2 text-sm">
          {QUEUES.map((queue) => (
            <li key={queue.label}>
              <Link
                className="text-link underline underline-offset-2"
                href={listHref(LICENCES_PATH, { status: queue.status }) as Route}
              >
                {queue.label}
              </Link>{' '}
              <span className="text-foreground-muted">— {queue.what}</span>
            </li>
          ))}
          <li>
            <Link
              className="text-link underline underline-offset-2"
              href={listHref(INVOICES_PATH, { status: 'failed' }) as Route}
            >
              Failed invoices
            </Link>{' '}
            <span className="text-foreground-muted">
              — Licences past due: nothing is released until the business pays.
            </span>
          </li>
          <li>
            <Link className="text-link underline underline-offset-2" href={INVOICES_PATH as Route}>
              Every invoice
            </Link>{' '}
            <span className="text-foreground-muted">
              — What each licence was charged, by status.
            </span>
          </li>
        </ul>
      </Panel>

      <Panel
        title="New dataset"
        description="A draft nobody can request. Its definition can change until it is published."
      >
        {!canManage ? (
          <output className="block text-sm text-foreground-muted">
            Defining or changing a dataset needs <Key>permission.finance.manage</Key>, which you do
            not hold.
          </output>
        ) : sources.ok && sources.data.length > 0 ? (
          <DatasetForm sources={sources.data} csrfField={<CsrfField />} />
        ) : (
          <p className="text-sm text-foreground-muted">
            A dataset is defined over a registered source, and none could be read.
          </p>
        )}
      </Panel>
    </>
  );
}
