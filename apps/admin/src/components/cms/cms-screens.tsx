/**
 * The CMS consoles' three screens (P90c · `CMS-1`; feature map §35, §40):
 * a list per node, the "new" form, and one document's page. Every node in
 * `CMS_EDITING_CONSOLES` draws these three with its own row, so the route
 * files are the table named.
 *
 * Drawn with `permission.cms.read` — the Read-only Auditor holds it — and
 * every form only for a holder of `permission.cms.manage`, which is what the
 * writes ask. The auditor sees the same editor, disabled, with a sentence
 * saying why.
 */

import type { Route } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Badge } from '@jeiger/ui';
import type { CmsDocumentDetail, CmsDocumentSummary, CmsDocumentStatus } from '@jeiger/contracts';
import { CMS_DOCUMENT_STATUSES, LegalDocumentKindSchema } from '@jeiger/contracts';

import { CmsCreateForm, CmsRestoreForm } from '@/components/cms/create-form';
import { CmsDocumentEditor } from '@/components/cms/document-editor';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import {
  CMS_KEY_LABELS,
  CMS_KIND_LABELS,
  CMS_MANAGE,
  CMS_OUTCOME_COPY,
  CMS_STATUS_LABELS,
  MASONRY_RULES_PATH,
  cmsConsoleOf,
  cmsDocumentPath,
  cmsNewPath,
  liveSentence,
  toCmsOutcome,
  type CmsConsole,
} from '@/lib/cms-consoles';
import {
  CMS_PAGE_SIZE,
  cmsDocument,
  cmsGallery,
  cmsRevision,
  defaultLanguage,
  legalAcceptanceCounts,
  listCmsDocuments,
} from '@/lib/server/cms';
import { csrfToken } from '@/lib/server/csrf';
import { currentSession } from '@/lib/server/roles';
import { listPlans } from '@/lib/server/subscriptions';

type SearchParams = Record<string, string | string[] | undefined>;

function one(params: SearchParams, name: string): string | undefined {
  const value = params[name];
  return typeof value === 'string' ? value : undefined;
}

function statusBadge(status: CmsDocumentStatus): React.JSX.Element {
  const tone = status === 'published' ? 'success' : status === 'draft' ? 'neutral' : 'warning';
  return (
    <Badge tone={tone} size="sm">
      {CMS_STATUS_LABELS[status]}
    </Badge>
  );
}

function keyLabel(summary: Pick<CmsDocumentSummary, 'key'>): string {
  return CMS_KEY_LABELS[summary.key] ?? summary.key;
}

function Outcome({ params }: { readonly params: SearchParams }): React.JSX.Element | null {
  const done = toCmsOutcome(one(params, 'done'));
  if (done === undefined) return null;
  return (
    <output
      className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
      data-testid="cms-outcome"
    >
      {CMS_OUTCOME_COPY[done]}
    </output>
  );
}

/** A link across to Home Feed ▸ Masonry Rules, where the masonry is edited (HOME-7). */
function MasonryNote(): React.JSX.Element {
  return (
    <p className="text-sm text-foreground-muted">
      The masonry feed&apos;s own rules — its featured ratio, scoring weights and interleaving — are
      not CMS documents. They are edited at{' '}
      <Link className="underline" href={MASONRY_RULES_PATH as Route}>
        Home Feed ▸ Masonry Rules
      </Link>
      .
    </p>
  );
}

/* -------------------------------------------------------------------- list */

export async function CmsListScreen({
  entry,
  params,
}: {
  readonly entry: CmsConsole;
  readonly params: SearchParams;
}): Promise<React.JSX.Element> {
  const statusParam = one(params, 'status');
  const status = CMS_DOCUMENT_STATUSES.find((value) => value === statusParam);
  const offsetParam = Number(one(params, 'offset') ?? '0');
  const offset = Number.isInteger(offsetParam) && offsetParam >= 0 ? offsetParam : 0;

  const [session, list] = await Promise.all([
    currentSession(),
    listCmsDocuments({ type: entry.type, kinds: entry.kinds, status, offset }),
  ]);
  const canManage = can(session, CMS_MANAGE);
  const legal =
    entry.type === 'legal'
      ? await Promise.all(
          LegalDocumentKindSchema.options.map(async (kind) => ({
            kind,
            counts: await legalAcceptanceCounts(kind),
          })),
        )
      : [];

  const filterHref = (next: CmsDocumentStatus | undefined) =>
    (next === undefined ? entry.path : `${entry.path}?status=${next}`) as Route;

  return (
    <>
      <PageHeader
        title={entry.label}
        description={entry.description}
        actions={
          canManage ? (
            <Link
              href={cmsNewPath(entry) as Route}
              className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-muted"
            >
              New {entry.noun}
            </Link>
          ) : undefined
        }
      />
      <Outcome params={params} />
      {entry.type === 'home_section' ? <MasonryNote /> : null}

      <Panel title={`${entry.label} documents`}>
        <nav aria-label="Filter by status" className="flex flex-wrap gap-3 pb-3 text-sm">
          <Link
            href={filterHref(undefined)}
            aria-current={status === undefined ? 'page' : undefined}
            className={status === undefined ? 'font-semibold' : 'underline'}
          >
            All
          </Link>
          {CMS_DOCUMENT_STATUSES.map((value) => (
            <Link
              key={value}
              href={filterHref(value)}
              aria-current={status === value ? 'page' : undefined}
              className={status === value ? 'font-semibold' : 'underline'}
            >
              {CMS_STATUS_LABELS[value]}
            </Link>
          ))}
        </nav>
        {list.ok ? (
          <>
            <DataTable
              caption={`${entry.label} documents, most recently edited first.`}
              columns={[
                { key: 'key', header: entry.type === 'seo' ? 'Path' : 'Document' },
                { key: 'kind', header: 'Kind' },
                { key: 'status', header: 'Status' },
                { key: 'version', header: 'Live version', numeric: true },
                { key: 'changes', header: 'Draft' },
                { key: 'locales', header: 'Languages', mono: true },
                { key: 'updated', header: 'Last edited', mono: true },
              ]}
              rows={list.data.items.map((item) => ({
                key: item.id,
                cells: {
                  key: (
                    <Link className="underline" href={cmsDocumentPath(entry, item.id) as Route}>
                      {keyLabel(item)}
                    </Link>
                  ),
                  kind: item.kind === null ? <Dash /> : CMS_KIND_LABELS[item.kind],
                  status: statusBadge(item.status),
                  version: item.publishedVersion ?? <Dash />,
                  changes:
                    item.status === 'published' && !item.hasUnpublishedChanges
                      ? 'Same as live'
                      : 'Unpublished changes',
                  locales: item.locales.length === 0 ? <Dash /> : item.locales.join(', '),
                  updated: item.updatedAt,
                },
              }))}
              empty={
                status === undefined
                  ? `No ${entry.noun} has been written yet. Nothing on this screen reaches any surface until it is published.`
                  : `No ${entry.noun} is ${CMS_STATUS_LABELS[status].toLowerCase()}.`
              }
            />
            <p className="pt-2 text-xs text-foreground-muted">
              {pageSummary(list.data.items.length, list.data.total, `${entry.noun}s`)}
              {offset + CMS_PAGE_SIZE < list.data.total ? (
                <>
                  {' '}
                  <Link
                    className="underline"
                    href={
                      `${entry.path}?${new URLSearchParams({ ...(status === undefined ? {} : { status }), offset: String(offset + CMS_PAGE_SIZE) }).toString()}` as Route
                    }
                  >
                    Next page
                  </Link>
                </>
              ) : null}
            </p>
          </>
        ) : (
          <ReadNotice reason={list.reason} />
        )}
      </Panel>

      {entry.type === 'legal' ? (
        <Panel
          title="Acceptances"
          description="How many accounts accepted each published version. Counts only — no account is named anywhere in this console. An erased account's acceptances are erased with it (PRD §12 q727)."
        >
          <DataTable
            caption="Acceptances per legal document and version."
            columns={[
              { key: 'kind', header: 'Document' },
              { key: 'version', header: 'Version', numeric: true },
              { key: 'required', header: 'Asks everyone again' },
              { key: 'published', header: 'Published', mono: true },
              { key: 'acceptances', header: 'Accepted by', numeric: true },
            ]}
            rows={legal.flatMap(({ kind, counts }) =>
              counts.ok
                ? counts.data.versions.map((version) => ({
                    key: `${kind}:${String(version.version)}`,
                    cells: {
                      kind: CMS_KEY_LABELS[kind] ?? kind,
                      version: version.version,
                      required: version.requiresAcceptance ? 'Yes' : 'No',
                      published: version.publishedAt,
                      acceptances: version.acceptances,
                    },
                  }))
                : [],
            )}
            empty="No legal document has been published yet, so nobody has accepted anything."
          />
          {legal.some(({ counts }) => !counts.ok) ? (
            <p className="pt-2 text-sm text-foreground-muted">Some counts could not be read.</p>
          ) : null}
        </Panel>
      ) : null}
    </>
  );
}

/* --------------------------------------------------------------------- new */

export async function CmsNewScreen({
  entry,
}: {
  readonly entry: CmsConsole;
}): Promise<React.JSX.Element> {
  const [session, locale, csrf, existing] = await Promise.all([
    currentSession(),
    defaultLanguage(),
    csrfToken(),
    entry.fixedKeys === undefined
      ? Promise.resolve(undefined)
      : listCmsDocuments({ type: entry.type, limit: 50 }),
  ]);
  const canManage = can(session, CMS_MANAGE);
  const taken =
    existing?.ok === true ? new Set(existing.data.items.map((item) => item.key)) : undefined;
  const freeKeys =
    entry.fixedKeys === undefined
      ? undefined
      : entry.fixedKeys.filter((key) => taken === undefined || !taken.has(key));

  return (
    <>
      <PageHeader
        title={`New ${entry.noun}`}
        description={`${entry.label}. ${entry.description}`}
      />
      <Panel
        title="Start a draft"
        description="A draft reaches no surface. Write the rest — blocks, pictures, other languages — on its own page, then publish it."
      >
        {!canManage ? (
          <EmptyNotice>
            Creating a document needs permission.cms.manage. This view is read-only.
          </EmptyNotice>
        ) : existing !== undefined && !existing.ok ? (
          <ReadNotice reason={existing.reason} />
        ) : (
          <CmsCreateForm entry={entry} csrf={csrf} freeKeys={freeKeys} defaultLocale={locale} />
        )}
      </Panel>
      <p className="text-sm">
        <Link className="underline" href={entry.path as Route}>
          Back to {entry.label}
        </Link>
      </p>
    </>
  );
}

/* ---------------------------------------------------------------- document */

const PICTURE_TYPES = new Set<CmsDocumentDetail['type']>(['page', 'legal', 'home_section', 'seo']);
type RevisionColumn = 'version' | 'published' | 'acceptance' | 'accepted' | 'actions';

const RULE_TYPES = new Set<CmsDocumentDetail['type']>(['nav_menu', 'announcement']);

export async function CmsDocumentScreen({
  entry,
  id,
  params,
}: {
  readonly entry: CmsConsole;
  readonly id: string;
  readonly params: SearchParams;
}): Promise<React.JSX.Element> {
  const read = await cmsDocument(id);
  if (!read.ok && read.reason === 'not_found') notFound();
  if (!read.ok) {
    return (
      <>
        <PageHeader title={entry.label} />
        <Panel title="This document">
          <ReadNotice reason={read.reason} />
        </Panel>
      </>
    );
  }
  const detail = read.data;
  // A document edited into another node's kind lives on that node's screen now.
  const home = cmsConsoleOf(detail.type, detail.kind);
  if (home === undefined) notFound();
  if (home.path !== entry.path) redirect(cmsDocumentPath(home, detail.id) as Route);

  const revisionParam = Number(one(params, 'revision'));
  const viewing = Number.isInteger(revisionParam) && revisionParam > 0 ? revisionParam : undefined;

  const [session, csrf, locale, gallery, plans, counts, revision] = await Promise.all([
    currentSession(),
    csrfToken(),
    defaultLanguage(),
    PICTURE_TYPES.has(detail.type) ? cmsGallery(detail.id) : Promise.resolve(undefined),
    RULE_TYPES.has(detail.type) ? listPlans() : Promise.resolve(undefined),
    detail.type === 'legal' && LegalDocumentKindSchema.safeParse(detail.key).success
      ? legalAcceptanceCounts(LegalDocumentKindSchema.parse(detail.key))
      : Promise.resolve(undefined),
    viewing === undefined ? Promise.resolve(undefined) : cmsRevision(detail.id, viewing),
  ]);
  const canManage = can(session, CMS_MANAGE);
  const countOf = new Map(
    counts?.ok === true ? counts.data.versions.map((v) => [v.version, v.acceptances]) : [],
  );

  return (
    <>
      <PageHeader
        title={`${entry.label}: ${keyLabel(detail)}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {statusBadge(detail.status)}
            {detail.kind === null ? null : <span>{CMS_KIND_LABELS[detail.kind]}</span>}
            <span>{liveSentence(detail)}</span>
          </span>
        }
      />
      <Outcome params={params} />
      {detail.type === 'home_section' ? <MasonryNote /> : null}

      <Panel
        title="Draft"
        description="What you edit here reaches no surface until it is published. Publishing freezes it into the next numbered version."
      >
        {gallery !== undefined && !gallery.ok ? (
          <p className="pb-2 text-sm text-foreground-muted">
            This document&apos;s pictures could not be read, so the picture fields list none.
          </p>
        ) : null}
        {plans !== undefined && !plans.ok ? (
          <p className="pb-2 text-sm text-foreground-muted">
            The plan catalogue could not be read, so a rule cannot be narrowed to a plan here.
          </p>
        ) : null}
        <CmsDocumentEditor
          key={detail.updatedAt}
          entry={entry}
          detail={detail}
          csrf={csrf}
          canManage={canManage}
          gallery={gallery?.ok === true ? gallery.data : []}
          defaultLocale={locale}
          visibility={{
            plans:
              plans?.ok === true
                ? plans.data.map((plan) => ({ id: plan.id, name: plan.name }))
                : [],
          }}
        />
      </Panel>

      <Panel
        title="Revisions"
        description="Every published version, newest first. A revision cannot be changed or deleted; restoring one copies it into the draft."
      >
        <DataTable<RevisionColumn>
          caption="Published revisions of this document, newest first."
          columns={
            detail.type === 'legal'
              ? [
                  { key: 'version', header: 'Version', numeric: true },
                  { key: 'published', header: 'Published', mono: true },
                  { key: 'acceptance', header: 'Asks everyone again' },
                  { key: 'accepted', header: 'Accepted by', numeric: true },
                  { key: 'actions', header: 'Actions' },
                ]
              : [
                  { key: 'version', header: 'Version', numeric: true },
                  { key: 'published', header: 'Published', mono: true },
                  { key: 'actions', header: 'Actions' },
                ]
          }
          rows={detail.revisions.map((entryRevision) => ({
            key: String(entryRevision.version),
            cells: {
              version: entryRevision.version,
              published: entryRevision.publishedAt,
              acceptance: entryRevision.requiresAcceptance ? 'Yes' : 'No',
              accepted: countOf.get(entryRevision.version) ?? (counts?.ok === true ? 0 : <Dash />),
              actions: (
                <span className="flex flex-wrap items-center gap-2">
                  <Link
                    className="underline"
                    href={
                      `${cmsDocumentPath(entry, detail.id)}?revision=${String(entryRevision.version)}` as Route
                    }
                  >
                    View version {entryRevision.version}
                  </Link>
                  {canManage ? (
                    <CmsRestoreForm
                      entry={entry}
                      documentId={detail.id}
                      version={entryRevision.version}
                      csrf={csrf}
                    />
                  ) : null}
                </span>
              ),
            },
          }))}
          empty="Not published yet, so there are no revisions."
        />
        {revision === undefined ? null : revision.ok ? (
          <div className="grid gap-2 pt-4" data-testid="cms-revision">
            <h3 className="text-sm font-semibold">
              Version {revision.data.version}, exactly as it went live
            </h3>
            <pre className="max-h-96 overflow-auto rounded-card border border-border bg-surface-muted p-3 text-xs">
              {JSON.stringify(revision.data.body, null, 2)}
            </pre>
          </div>
        ) : (
          <ReadNotice reason={revision.reason} />
        )}
      </Panel>

      <p className="text-sm">
        <Link className="underline" href={entry.path as Route}>
          Back to {entry.label}
        </Link>
      </p>
    </>
  );
}
