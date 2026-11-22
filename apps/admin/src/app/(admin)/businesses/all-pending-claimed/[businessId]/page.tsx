/**
 * One listing (`BIZ-1`, `BIZ-7`, feature map §7, §40).
 *
 * Everything about it, its moderated fields, its status control, and the
 * reports filed against it.
 *
 * ## The name is not editable here, and that is the approval step
 *
 * Feature map §7 puts "approve name changes" in the Super Admin column, so a
 * rename is a `name_change` submission decided in the queue. A name field on
 * this form would be that approval with the approval taken out of it, which is
 * why `UpdateBusinessDto` does not carry one.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import { venueTier } from '@jeiger/contracts';

import { BusinessModerationForm } from '@/components/businesses/business-moderation-form';
import { BusinessStatusForm } from '@/components/businesses/business-status-form';
import { VenueModeForm } from '@/components/businesses/venue-mode-form';
import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { ReportRow } from '@/components/businesses/report-row';
import { can } from '@/lib/operator';
import { getBusiness, listBusinessReports } from '@/lib/server/businesses';
import { currentSession } from '@/lib/server/roles';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly businessId: string }>;
}): Promise<Metadata> {
  return { title: `Listing ${(await params).businessId.slice(0, 8)}` };
}

export default async function BusinessDetailPage({
  params,
}: {
  readonly params: Promise<{ readonly businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;

  const [session, listing, reports] = await Promise.all([
    currentSession(),
    getBusiness(businessId),
    listBusinessReports({ businessId }),
  ]);

  const canVerify = session !== undefined && can(session, 'permission.business.verify');

  if (!listing.ok) {
    return (
      <>
        <PageHeader title="Listing" description="From the businesses console." />
        <Panel title="This listing">
          <ReadNotice reason={listing.reason} />
        </Panel>
      </>
    );
  }

  const row = listing.data;

  return (
    <>
      <PageHeader
        title={row.name}
        description={
          <>
            <span className="font-mono">{row.slug}</span> ·{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={'/businesses/all-pending-claimed' as Route}
            >
              back to the listings
            </Link>
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge mono size="sm" tone={row.status === 'published' ? 'success' : 'neutral'}>
              {row.status}
            </Badge>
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
          </div>
        }
      />

      <Panel title="Facts">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-foreground-muted">Id</dt>
          <dd className="font-mono break-all">{row.id}</dd>
          <dt className="text-foreground-muted">Owner</dt>
          <dd className="font-mono break-all">{row.ownerUserId ?? 'unclaimed'}</dd>
          <dt className="text-foreground-muted">Claimed</dt>
          <dd className="font-mono">{row.claimedAt ?? 'never'}</dd>
          <dt className="text-foreground-muted">Location</dt>
          <dd className="font-mono break-all">{row.locationId ?? 'unresolved'}</dd>
          <dt className="text-foreground-muted">Contact</dt>
          <dd className="font-mono break-all">
            {[row.phone, row.email, row.website].filter(Boolean).join(' · ') || '—'}
          </dd>
          <dt className="text-foreground-muted">Venue capacity</dt>
          <dd className="font-mono">{row.venueCapacity ?? '—'}</dd>
          <dt className="text-foreground-muted">Created</dt>
          <dd className="font-mono">{row.createdAt}</dd>
        </dl>
      </Panel>

      {canVerify ? (
        <>
          <Panel
            title="Status"
            description="Suspending or removing takes the listing and its catalogue out of every public surface. The row stays."
          >
            <BusinessStatusForm businessId={row.id} status={row.status} csrfField={<CsrfField />} />
          </Panel>

          <Panel
            title="Venue tier and booking mode"
            description={`Tier: ${venueTier(row)} (derived from the claim and verifications). A location-only listing takes no booking request, hold or court payment (TASK-241e/f).`}
          >
            <VenueModeForm businessId={row.id} csrfField={<CsrfField />} />
          </Panel>

          <Panel
            title="Moderate"
            description="Feature map §7's editable fields. The name is absent: a rename is a name_change submission, decided in the queue."
          >
            <BusinessModerationForm business={row} csrfField={<CsrfField />} />
          </Panel>
        </>
      ) : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.business.read</span> and not{' '}
          <span className="font-mono">permission.business.verify</span>, so this listing is shown
          and offers no controls.
        </output>
      )}

      <Panel
        title="Reports against this listing"
        description="Suggested edits go to the edit-review desk; duplicates and fraud to the investigation desk."
      >
        {reports.ok ? (
          reports.data.items.length === 0 ? (
            <p className="text-sm text-foreground-muted">Nothing has been reported.</p>
          ) : (
            <div>
              {reports.data.items.map((report) => (
                <ReportRow
                  key={report.id}
                  report={report}
                  canDecide={canVerify}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={reports.reason} />
        )}
      </Panel>
    </>
  );
}
