/**
 * A section's own slice of `admin_audit` (`CFG-2`, feature map §40).
 *
 * Three §40 sections end in a *History* node — Trust & Safety, Subscriptions,
 * and the per-row links the taxonomy and business screens carry. Every one of
 * them is the same question asked of the same append-only table with a
 * different `entity_type`, so this is the Audit Logs viewer pointed at a
 * filter rather than three copies of it.
 *
 * ## It reads several entity types and merges nothing
 *
 * A section's history is rarely one table's worth: "what happened to
 * subscriptions" spans `plan`, `user_subscription` and `coupon`. `GET
 * /admin/audit` filters on one `entityType` at a time — that is the index the
 * table carries — so this reads them in parallel and interleaves by timestamp.
 * The merge is *display* only: each page is still keyset-paged at the API, and
 * this deliberately does **not** offer a "next page" across the merge, because
 * a cursor over three independent keysets is a thing that quietly skips rows.
 * The panel says how far back it reached instead.
 *
 * ## A refusal is per type, and named
 *
 * An operator who holds `permission.audit.read` sees everything here; one who
 * does not sees the explanation once rather than three empty tables.
 */

import type { AuditEntry } from '@jeiger/contracts';

import { AuditTable } from '@/components/audit/audit-table';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { auditPage, type AuditEntityType } from '@/lib/server/audit';

/** How many rows to read per entity type. Well under the API's cap of 200. */
const PER_TYPE = 25;

export async function HistoryPanel({
  title,
  description,
  entityTypes,
}: {
  readonly title: string;
  readonly description: React.ReactNode;
  /** The `admin_audit.entity_type` values this section's changes are filed under. */
  readonly entityTypes: readonly AuditEntityType[];
}): Promise<React.JSX.Element> {
  const pages = await Promise.all(
    entityTypes.map(async (entityType) => auditPage({ entityType, limit: PER_TYPE })),
  );

  const refusal = pages.find((page) => !page.ok);
  if (refusal !== undefined && !refusal.ok) {
    return (
      <Panel title={title} description={description}>
        <ReadNotice reason={refusal.reason} />
      </Panel>
    );
  }

  const entries: readonly AuditEntry[] = pages
    .flatMap((page) => (page.ok ? page.data.items : []))
    .toSorted((left, right) => (left.at < right.at ? 1 : left.at > right.at ? -1 : 0));

  const truncated = pages.some((page) => page.ok && page.data.items.length === PER_TYPE);

  return (
    <Panel
      title={title}
      description={description}
      actions={
        <span className="font-mono text-xs text-foreground-subtle">{entityTypes.join(' · ')}</span>
      }
    >
      {entries.length === 0 ? (
        <EmptyNotice>
          Nothing has been changed here yet. `admin_audit` is append-only, so an empty history means
          no administrator has acted — not that a record was removed.
        </EmptyNotice>
      ) : (
        <>
          <AuditTable entries={entries} />
          {truncated ? (
            <p className="pt-3 text-xs text-foreground-muted">
              The newest {PER_TYPE} changes per kind. For everything, and for paging, use{' '}
              <span className="font-mono">System ▸ Audit Logs</span> — it pages one kind at a time,
              which is the only way to walk this table without skipping rows.
            </p>
          ) : null}
        </>
      )}
    </Panel>
  );
}
