/**
 * Businesses ▸ Products ▸ Permits (TASK-295 · `BIZ-12` D, PDD §8.15 D).
 *
 * The review queue for the PH permits a product type requires before it can be
 * published — patterned on Shopee's: a seller permit (FDA LTO, Mayor's permit)
 * filed once per business, a product certification (FDA CPR / CPN, NMIS, DTI
 * PS/ICC, NTC) per product. Each is a number, an expiry date and proof files.
 *
 * ## A sub-page of Products, not a §40 node
 *
 * §40's Businesses section names six children and `nav.test.ts` holds the nav
 * to them; permits gate products, and the routes ask the Products node's keys
 * (`permission.business.read` to list, `permission.business.verify` to
 * decide), so the queue lives here, linked from Products.
 *
 * ## The proofs are shown, from signed URLs the API chose
 *
 * Proof files are private `permit` media; each row carries short-lived signed
 * URLs (`media.signed_url_ttl_seconds`). `<img>` rather than `next/image`, for
 * `components/content/media-card.tsx`'s reason, and each opens full size in a
 * new tab. A URL that has lapsed is a reload away.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Select } from '@jeiger/ui';
import { PERMIT_KIND_INFO, PERMIT_KINDS, PERMIT_STATUSES } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { PermitDecision } from '@/components/businesses/permit-decision';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import {
  PERMIT_DECISION_TEXT,
  PERMIT_LEVEL_LABELS,
  PERMIT_PAGE_SIZE,
  PERMIT_STATUS_TONES,
  PRODUCTS_PATH,
  permitDecidable,
  permitDecidedOf,
  permitKindLabel,
  permitKindOf,
  permitOffsetOf,
  permitsHref,
  permitStatusOf,
} from '@/lib/permit-consoles';
import { listPermits } from '@/lib/server/permits';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Permits' };

export default async function PermitsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = permitStatusOf(one(params['status']));
  const kind = permitKindOf(one(params['kind']));
  const offset = permitOffsetOf(one(params['offset']));
  const decided = permitDecidedOf(one(params['decided']));

  const [session, permits] = await Promise.all([
    currentSession(),
    listPermits({ status, kind, offset }),
  ]);

  const canVerify = session !== undefined && can(session, 'permission.business.verify');

  return (
    <>
      <PageHeader
        title="Permits"
        description="The permits a product type requires before it can be published — FDA, NMIS, DTI and NTC, patterned on Shopee. Approve one and the business can publish what needs it; reject one and say why."
        actions={
          <form className="flex flex-wrap items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status}
              options={PERMIT_STATUSES.map((value) => ({ value, label: value }))}
            />
            <Select
              name="kind"
              label="Kind"
              defaultValue={kind ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...PERMIT_KINDS.map((value) => ({ value, label: PERMIT_KIND_INFO[value].label })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      />

      {decided === undefined ? null : (
        <output className="block text-sm text-foreground-muted" data-slot="permit-decided">
          {PERMIT_DECISION_TEXT[decided]}
        </output>
      )}

      <Panel
        title="Queue"
        description={
          permits.ok
            ? pageSummary(permits.data.items.length, permits.data.total, 'permits', 'permit')
            : undefined
        }
      >
        {permits.ok ? (
          <DataTable
            caption="Permits in the selected state, oldest first, with their number, expiry and proof files."
            empty={
              status === 'reviewing'
                ? 'Nothing is waiting. A business files these from its product editor or its Permits page.'
                : `No ${status} permits.`
            }
            columns={[
              { key: 'kind', header: 'Permit' },
              { key: 'subject', header: 'Business · product' },
              { key: 'number', header: 'Number', mono: true },
              { key: 'expires', header: 'Expires', mono: true },
              { key: 'filed', header: 'Filed', mono: true },
              { key: 'proofs', header: 'Proofs' },
              { key: 'status', header: 'Status' },
              { key: 'decide', header: '' },
            ]}
            rows={permits.data.items.map((row) => ({
              key: `${row.level}:${row.id}`,
              cells: {
                kind: (
                  <span className="space-y-0.5">
                    <span className="block">{permitKindLabel(row.permitKind)}</span>
                    <span className="block text-xs text-foreground-muted">
                      {PERMIT_LEVEL_LABELS[row.level]}
                    </span>
                  </span>
                ),
                subject: (
                  <span className="space-y-0.5">
                    <Link
                      className="text-link underline underline-offset-2"
                      href={`/businesses/all-pending-claimed/${row.businessId}` as Route}
                    >
                      {row.businessName ?? row.businessId.slice(0, 8)}
                    </Link>
                    {row.productId === null ? null : (
                      <span className="block text-xs text-foreground-muted">
                        {row.productName ?? row.productId.slice(0, 8)}
                      </span>
                    )}
                  </span>
                ),
                number: row.number,
                expires: row.expiresOn,
                filed: row.createdAt.slice(0, 10),
                proofs:
                  (row.proofUrls ?? []).length === 0 ? (
                    <span className="text-xs text-foreground-subtle">
                      {row.proofMediaIds.length} file(s), none viewable — not an image, or rejected
                      by moderation
                    </span>
                  ) : (
                    <span className="flex flex-wrap gap-1.5">
                      {(row.proofUrls ?? []).map((url, index) => (
                        <a
                          key={url}
                          href={url}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="block size-16 overflow-hidden rounded-md border border-border"
                          aria-label={`Open proof ${String(index + 1)} of the ${permitKindLabel(row.permitKind)} in a new tab`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- a signed
                              bearer URL on a per-deployment origin; see the header. */}
                          <img src={url} alt="" className="h-full w-full object-cover" />
                        </a>
                      ))}
                    </span>
                  ),
                status: (
                  <span className="space-y-1">
                    <Badge mono size="sm" tone={PERMIT_STATUS_TONES[row.status]}>
                      {row.status}
                    </Badge>
                    {row.note === null ? null : (
                      <span className="block text-xs text-foreground-muted">{row.note}</span>
                    )}
                  </span>
                ),
                decide:
                  canVerify && permitDecidable(row.status) ? (
                    <PermitDecision
                      level={row.level}
                      permitId={row.id}
                      filterStatus={status}
                      filterKind={kind}
                      csrfField={<CsrfField />}
                    />
                  ) : null,
              },
            }))}
          />
        ) : (
          <ReadNotice reason={permits.reason} />
        )}
        {permits.ok && permits.data.total > offset + PERMIT_PAGE_SIZE ? (
          <p className="mt-3 text-sm">
            <Link
              className="text-link underline underline-offset-2"
              href={
                // `status` is always set, so the address already has a query.
                `${permitsHref({ status, kind })}&offset=${String(offset + PERMIT_PAGE_SIZE)}` as Route
              }
            >
              Next page
            </Link>
          </p>
        ) : null}
      </Panel>

      {canVerify ? null : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.business.read</span> and not{' '}
          <span className="font-mono">permission.business.verify</span>, so the permits are listed
          and no decisions are offered.
        </output>
      )}

      <p className="text-sm text-foreground-muted">
        Back to{' '}
        <Link className="text-link underline underline-offset-2" href={PRODUCTS_PATH as Route}>
          Businesses ▸ Products
        </Link>
        .
      </p>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
