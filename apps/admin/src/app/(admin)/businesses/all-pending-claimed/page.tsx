/**
 * Businesses ▸ All/Pending/Claimed (`BIZ-1`, feature map §7, §40).
 *
 * ## The section's name reads as three statuses and is not
 *
 * `status` is the lifecycle — `draft`, `published`, `suspended`, `removed` —
 * and *claimed* is `claimed_at IS NOT NULL`. A published listing nobody has
 * claimed and a published listing with an owner are the same status and
 * entirely different things to a support agent, so they are two filters and the
 * table shows both.
 *
 * "Pending" in §40's sense is the submission queue rather than a listing state:
 * a listing does not exist until a submission is approved. That queue is
 * *Duplicates & Edits*, and this screen links to it rather than showing a
 * status nothing ever holds.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { BUSINESS_STATUSES, type BusinessStatus } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, pageSummary } from '@/components/table';
import { listBusinesses } from '@/lib/server/businesses';

export const metadata: Metadata = { title: 'All/Pending/Claimed' };

export default async function BusinessesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = BUSINESS_STATUSES.find((value) => value === one(params['status']));
  const claimed = boolish(one(params['claimed']));
  const q = one(params['q']);

  const listings = await listBusinesses({
    ...(status === undefined ? {} : { status: status as BusinessStatus }),
    ...(claimed === undefined ? {} : { claimed }),
    ...(q === undefined ? {} : { q }),
  });

  return (
    <>
      <PageHeader
        title="All/Pending/Claimed"
        description="Every listing, in whatever state. A listing does not exist until a submission is approved, so “pending” lives in the submission queue rather than here."
      />

      <Panel title="Find">
        <form className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Input name="q" label="Name contains" defaultValue={q ?? ''} />
          <Select
            name="status"
            label="Status"
            defaultValue={status ?? ''}
            options={[
              { value: '', label: '— any —' },
              ...BUSINESS_STATUSES.map((value) => ({ value, label: value })),
            ]}
          />
          <Select
            name="claimed"
            label="Ownership"
            defaultValue={claimed === undefined ? '' : String(claimed)}
            options={[
              { value: '', label: '— either —' },
              { value: 'true', label: 'claimed' },
              { value: 'false', label: 'unclaimed' },
            ]}
          />
          <Button type="submit" variant="secondary">
            Filter
          </Button>
        </form>
      </Panel>

      <Panel
        title="Listings"
        description={
          listings.ok
            ? pageSummary(listings.data.items.length, listings.data.total, 'listings')
            : undefined
        }
      >
        {listings.ok ? (
          <DataTable
            caption="Business listings, newest first, with their status, ownership and badges."
            empty="No listings match. A listing is created by approving an `add` submission, or by an import — the businesses table ships empty."
            columns={[
              { key: 'name', header: 'Listing' },
              { key: 'slug', header: 'Slug', mono: true },
              { key: 'status', header: 'Status' },
              { key: 'owner', header: 'Owner' },
              { key: 'badges', header: 'Badges' },
              { key: 'created', header: 'Created', mono: true },
            ]}
            rows={listings.data.items.map((row) => ({
              key: row.id,
              cells: {
                name: (
                  <Link
                    className="text-link underline underline-offset-2"
                    href={`/businesses/all-pending-claimed/${row.id}` as Route}
                  >
                    {row.name}
                  </Link>
                ),
                slug: row.slug,
                status: (
                  <Badge mono size="sm" tone={row.status === 'published' ? 'success' : 'neutral'}>
                    {row.status}
                  </Badge>
                ),
                owner:
                  row.claimedAt === null ? (
                    <Badge mono size="sm" tone="warning">
                      unclaimed
                    </Badge>
                  ) : (
                    <span className="font-mono text-xs break-all">
                      {row.ownerUserId ?? 'claimed, no owner row'}
                    </span>
                  ),
                badges: (
                  <span className="flex flex-wrap gap-1.5">
                    {row.verifiedAt === null ? null : (
                      <Badge mono size="sm" tone="success">
                        verified
                      </Badge>
                    )}
                    {row.licenseVerifiedAt === null ? null : (
                      <Badge mono size="sm" tone="success">
                        licensed
                      </Badge>
                    )}
                    {row.venueCapable ? (
                      <Badge mono size="sm" tone="uv">
                        venue
                      </Badge>
                    ) : null}
                  </span>
                ),
                created: row.createdAt.slice(0, 10),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={listings.reason} />
        )}
      </Panel>

      <Panel title="Where listings come from">
        <p className="text-sm text-foreground-muted">
          An <span className="font-mono">add</span> submission, approved on{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/businesses/duplicates-edits' as Route}
          >
            Businesses ▸ Duplicates &amp; Edits
          </Link>
          , creates a <strong>published</strong> listing and makes the submitter its owner in one
          transaction. A <span className="font-mono">claim</span> on an existing listing does the
          second half without the first. Both write <span className="font-mono">admin_audit</span>{' '}
          inside that transaction — an approved claim that lost its role grant would leave a listing
          claimed by somebody who cannot open it.
        </p>
      </Panel>
    </>
  );
}

function boolish(value: string | undefined): boolean | undefined {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
