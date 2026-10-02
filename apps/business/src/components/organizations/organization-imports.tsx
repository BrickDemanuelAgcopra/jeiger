'use client';

/**
 * Bulk updates (P101e · ADR-141): upload a CSV, read the dry run's problems
 * by record and column and the rows it would change, then apply or discard.
 * Applying is offered only while the upload is `validated` and has rows; the
 * results are the API's, row by row, each refused section in the listing
 * service's own words.
 */

import { useTranslations } from 'next-intl';
import { Input } from '@jeiger/ui';
import {
  ORGANIZATION_IMPORT_COLUMNS,
  ORGANIZATION_IMPORT_MAX_CHARS,
  type OrganizationImport,
} from '@jeiger/contracts';

import {
  applyImportAction,
  discardImportAction,
  dryRunImportAction,
} from '@/actions/organization.actions';
import { ActionForm, Submit } from '@/components/action-form';

const TEXTAREA =
  'w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function ImportUploadForm({
  organizationId,
  csrfField,
}: {
  readonly organizationId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.bulk');
  return (
    <ActionForm
      action={dryRunImportAction}
      csrfField={csrfField}
      hidden={{ organizationId }}
      label={t('dryRun')}
      className="max-w-3xl space-y-4"
    >
      <div className="space-y-1">
        <p className="type-label">{t('columnsTitle')}</p>
        <p className="text-sm text-foreground-muted">{t('columnsHint')}</p>
        <p className="font-mono text-xs">{ORGANIZATION_IMPORT_COLUMNS.join(', ')}</p>
      </div>
      <Input name="file" type="file" accept=".csv,text/csv" label={t('file')} />
      <div className="space-y-1.5">
        <label htmlFor="organization-import-csv" className="type-label">
          {t('paste')}
        </label>
        <textarea
          id="organization-import-csv"
          name="csv"
          rows={6}
          maxLength={ORGANIZATION_IMPORT_MAX_CHARS}
          className={TEXTAREA}
        />
      </div>
      <Submit>{t('dryRun')}</Submit>
    </ActionForm>
  );
}

export function ImportDecision({
  organizationId,
  upload,
  csrfField,
}: {
  readonly organizationId: string;
  readonly upload: OrganizationImport;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.upload');
  const tStatus = useTranslations('organizations.bulk.status');

  if (upload.status !== 'validated') {
    return (
      <p className="text-sm text-foreground-muted">
        {t('closed', { status: tStatus(upload.status) })}
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-start gap-3">
      {upload.rows.length === 0 ? null : (
        <ActionForm
          action={applyImportAction}
          csrfField={csrfField}
          hidden={{ organizationId, importId: upload.id }}
          className="space-y-2"
        >
          <p className="max-w-xl text-sm text-foreground-muted">{t('applyHint')}</p>
          <Submit>{t('apply', { count: upload.rows.length })}</Submit>
        </ActionForm>
      )}
      <ActionForm
        action={discardImportAction}
        csrfField={csrfField}
        hidden={{ organizationId, importId: upload.id }}
        className="inline"
      >
        <Submit variant="secondary">{t('discard')}</Submit>
      </ActionForm>
    </div>
  );
}

export function ImportProblems({
  upload,
}: {
  readonly upload: OrganizationImport;
}): React.JSX.Element {
  const t = useTranslations('organizations.upload');
  if (upload.problems.length === 0) {
    return <p className="text-sm text-foreground-muted">{t('problemsNone')}</p>;
  }
  return (
    <div className="space-y-2">
      <p className="text-sm text-foreground-muted">{t('problemsHint')}</p>
      <SimpleTable
        caption={t('problemsTitle')}
        headers={[t('record'), t('column'), t('problem')]}
        rows={upload.problems.map((problem, index) => ({
          key: String(index),
          cells: [
            problem.record === null ? t('wholeFile') : String(problem.record),
            problem.column ?? '—',
            problem.message,
          ],
        }))}
      />
    </div>
  );
}

export function ImportRows({ upload }: { readonly upload: OrganizationImport }): React.JSX.Element {
  const t = useTranslations('organizations.upload');
  const tSection = useTranslations('organizations.section');
  if (upload.rows.length === 0)
    return <p className="text-sm text-foreground-muted">{t('rowsNone')}</p>;
  return (
    <SimpleTable
      caption={t('rowsTitle')}
      headers={[t('record'), t('location'), t('sections')]}
      rows={upload.rows.map((row) => ({
        key: String(row.record),
        cells: [
          String(row.record),
          row.location,
          row.sections.map((section) => tSection(section)).join(', '),
        ],
      }))}
    />
  );
}

export function ImportResults({
  upload,
}: {
  readonly upload: OrganizationImport;
}): React.JSX.Element | null {
  const t = useTranslations('organizations.upload');
  const tSection = useTranslations('organizations.section');
  if (upload.results === null) return null;
  return (
    <ul className="divide-y divide-border text-sm" data-testid="import-results">
      {upload.results.map((result) => (
        <li key={result.record} className="space-y-1 py-2" data-testid="import-result">
          <p>
            <span className="font-mono text-xs">#{result.record}</span>{' '}
            <span className="font-medium">{t(`outcome.${result.outcome}`)}</span>
          </p>
          {result.applied.length === 0 ? null : (
            <p className="text-xs text-foreground-muted">
              {t('applied', {
                sections: result.applied.map((section) => tSection(section)).join(', '),
              })}
            </p>
          )}
          {result.refused.map((refusal) => (
            <p key={refusal.section} className="text-xs text-danger">
              {t('refusedSection', {
                section: tSection(refusal.section),
                message: refusal.message,
              })}
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}

/** A small read-only table: a caption for screen readers, a header row, text cells. */
function SimpleTable({
  caption,
  headers,
  rows,
}: {
  readonly caption: string;
  readonly headers: readonly string[];
  readonly rows: readonly { readonly key: string; readonly cells: readonly string[] }[];
}): React.JSX.Element {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[32rem] border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border text-left">
            {headers.map((header) => (
              <th key={header} scope="col" className="py-2 pr-4 font-medium">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-b border-border align-top">
              {row.cells.map((cell, index) => (
                <td key={headers[index] ?? index} className="py-2 pr-4">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
