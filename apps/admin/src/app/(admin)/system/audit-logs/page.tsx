/**
 * System ▸ Audit Logs (`CFG-2`, feature map §38 "Immutable audit log of every
 * admin action", §40).
 *
 * ## There is no write on this screen, and there cannot be
 *
 * `admin_audit` is append-only, enforced by database triggers on UPDATE, DELETE
 * and TRUNCATE, and `GET /admin/audit` is the only route that touches it from
 * outside the module. A console able to edit an audit log would be the one
 * thing an audit log must not have; this page is a viewer, and
 * `lib/server/audit.ts` is a read module with nothing else in it.
 *
 * ## Keyset paging, with the cursor carried opaquely
 *
 * The log only grows at the head, so an offset into it skips rows as new ones
 * arrive — and a log that silently omits a row while somebody pages through it
 * is the one kind that must not. The API encodes `(at, id)` into a base64url
 * cursor and this page passes it back in the query string without decoding it.
 *
 * ## The filters are the two indexes the table carries
 *
 * `entityType`/`entityId` answers "what happened to this config key?", and
 * `actorId` answers "what did this operator do?". Both are index scans. A free
 * text search would be a sequential scan over the one table nobody may
 * truncate, which is why there is not one.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Button } from '@jeiger/ui';

import { AuditTable } from '@/components/audit/audit-table';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { AUDIT_ENTITY_TYPES, auditPage } from '@/lib/server/audit';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Audit Logs' };

export default async function AuditLogsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const session = await currentSession();
  if (session === undefined) notFound();

  const entityType = single(params['entityType']);
  const entityId = single(params['entityId']);
  const actorId = single(params['actorId']);
  const cursor = single(params['cursor']);

  const page = await auditPage({ entityType, entityId, actorId, cursor });

  return (
    <>
      <PageHeader
        title="Audit Logs"
        description="Every administrative change, newest first, with the value before and after it. Append-only — this screen offers no way to alter a row, and neither does the API."
      />

      <Panel title="Filters" description="The two indexes admin_audit carries.">
        {/*
         * A `GET` form: the filters end up in the URL, so a filtered view is a
         * link somebody can paste into a ticket — which is most of what an
         * audit console is used for. A `POST` would make every useful view
         * unshareable.
         */}
        <form method="get" className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-foreground-muted">Entity type</span>
            <select
              name="entityType"
              defaultValue={entityType ?? ''}
              className="h-10 rounded-input border border-border bg-surface-sunken px-3 text-sm"
            >
              <option value="">Any</option>
              <option value={AUDIT_ENTITY_TYPES.config}>{AUDIT_ENTITY_TYPES.config}</option>
              <option value={AUDIT_ENTITY_TYPES.featureFlag}>
                {AUDIT_ENTITY_TYPES.featureFlag}
              </option>
            </select>
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-foreground-muted">Entity id</span>
            <input
              name="entityId"
              defaultValue={entityId ?? ''}
              placeholder="rps.best_of@global"
              className="h-10 w-72 rounded-input border border-border bg-surface-sunken px-3 font-mono text-sm"
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-foreground-muted">Operator</span>
            <input
              name="actorId"
              defaultValue={actorId ?? ''}
              placeholder="user id"
              className="h-10 w-72 rounded-input border border-border bg-surface-sunken px-3 font-mono text-sm"
            />
          </label>

          <Button type="submit" variant="secondary">
            Apply
          </Button>
          <Button asChild variant="ghost">
            {/* Mine — the reason `/me/roles` carries `userId`. */}
            <Link href={`/system/audit-logs?actorId=${session.userId}` as Route}>My changes</Link>
          </Button>
          <Button asChild variant="ghost">
            <Link href="/system/audit-logs">Clear</Link>
          </Button>
        </form>

        <p className="mt-3 text-xs text-foreground-muted">
          An entity id is only applied together with a type, because the API refuses it alone — the
          index is on the pair.
        </p>
      </Panel>

      <Panel title="Entries">
        {page.ok ? (
          page.data.items.length === 0 ? (
            <EmptyNotice>
              No entry matches. An empty result here means nothing was recorded for those filters,
              not that anything was removed — nothing can be.
            </EmptyNotice>
          ) : (
            <>
              <AuditTable entries={page.data.items} />
              {page.data.nextCursor === null ? null : (
                <div className="mt-4">
                  <Button asChild variant="secondary">
                    <Link
                      href={
                        nextHref({
                          entityType,
                          entityId,
                          actorId,
                          cursor: page.data.nextCursor,
                        }) as Route
                      }
                    >
                      Older entries
                    </Link>
                  </Button>
                </div>
              )}
            </>
          )
        ) : (
          <ReadNotice reason={page.reason} />
        )}
      </Panel>
    </>
  );
}

/**
 * The next page's URL, carrying the filters and the cursor.
 *
 * The cursor is passed through exactly as the API produced it. Decoding it here
 * would be a second implementation of the paging rule, and the whole point of
 * keyset paging is that there is only one.
 */
function nextHref(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value.length > 0) search.set(key, value);
  }
  return `/system/audit-logs?${search.toString()}`;
}

function single(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.length === 0 ? undefined : value;
}
