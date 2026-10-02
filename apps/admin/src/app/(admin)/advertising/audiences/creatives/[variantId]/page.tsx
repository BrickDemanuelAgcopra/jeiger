/**
 * One creative variant (P101j · `ADS-3` over P101g; ADR-145 §3): what it says,
 * whose brand it carries beside the organization's (a co-branded variant's
 * partner, and when they agreed), how a dynamic one fills for each covered
 * location, and the decision — approve, reject or retire, from the transition
 * table, with a note for the last two (`permission.ad.manage`, audited).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { CreativeDecisionForm } from '@/components/enterprise-ads/decision-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  AD_MANAGE,
  AUDIENCES_PATH,
  ENTERPRISE_ADS_OUTCOME_TEXT,
  enterpriseAdsOutcomeOf,
} from '@/lib/enterprise-ads-consoles';
import { can } from '@/lib/operator';
import { readCreative } from '@/lib/server/enterprise-ads';
import { organizationLocations, readOrganization } from '@/lib/server/organizations';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Creative variant' };

export default async function CreativePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ variantId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ variantId }, query] = await Promise.all([params, searchParams]);
  const [session, read] = await Promise.all([currentSession(), readCreative(variantId)]);
  if (!read.ok && read.reason === 'not_found') notFound();
  if (!read.ok) {
    return (
      <>
        <PageHeader title="Creative variant" />
        <ReadNotice reason={read.reason} />
      </>
    );
  }
  const variant = read.data;
  const [organization, locations] = await Promise.all([
    readOrganization(variant.organizationId),
    variant.previews.length === 0
      ? Promise.resolve(undefined)
      : organizationLocations(variant.organizationId),
  ]);
  const canManage = session !== undefined && can(session, AD_MANAGE);
  const done = enterpriseAdsOutcomeOf(query['done']);
  const locationName = new Map(
    (locations?.ok === true ? locations.data.items : []).map((location) => [
      location.businessId,
      location.businessName ?? 'A listing that no longer exists',
    ]),
  );

  return (
    <>
      <PageHeader
        title={variant.headline}
        description={`${variant.kind.replaceAll('_', ' ')} variant of ${organization.ok ? organization.data.name : 'an organization that was closed'}`}
      />
      <p>
        <Link
          href={`${AUDIENCES_PATH}?creatives=in_review` as Route}
          className="text-sm text-link underline underline-offset-2"
        >
          The review queue
        </Link>
      </p>
      {done === undefined ? null : (
        <output
          className="block text-sm text-success"
          data-testid="enterprise-ads-done"
          data-outcome={done}
        >
          {ENTERPRISE_ADS_OUTCOME_TEXT[done]}
        </output>
      )}

      <Panel
        title="What it says"
        actions={
          <Badge data-testid="creative-status" data-status={variant.status}>
            {variant.status.replaceAll('_', ' ')}
          </Badge>
        }
      >
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-foreground-muted">Headline</dt>
            <dd>{variant.headline}</dd>
          </div>
          <div>
            <dt className="text-foreground-muted">Button</dt>
            <dd>{variant.cta.replaceAll('_', ' ')}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-foreground-muted">Text</dt>
            <dd>{variant.body ?? '—'}</dd>
          </div>
          {variant.partner === null ? null : (
            <div className="sm:col-span-2">
              <dt className="text-foreground-muted">Co-brand partner</dt>
              <dd>
                {variant.partner.name ?? 'A listing that no longer exists'}
                {variant.partnerDecidedAt === null
                  ? ' · has not answered'
                  : ` · agreed ${variant.partnerDecidedAt.slice(0, 10)}`}
              </dd>
            </div>
          )}
          {variant.reviewNote === null ? null : (
            <div className="sm:col-span-2">
              <dt className="text-foreground-muted">Review note</dt>
              <dd data-testid="creative-review-note">{variant.reviewNote}</dd>
            </div>
          )}
        </dl>
      </Panel>

      {variant.previews.length === 0 ? null : (
        <Panel
          title="How it fills"
          description="A dynamic variant, filled for each covered location. A location that cannot fill a field is not served it."
        >
          <DataTable
            caption="Previews"
            columns={[
              { key: 'location', header: 'Location' },
              { key: 'headline', header: 'Headline' },
              { key: 'body', header: 'Text' },
              { key: 'served', header: 'Served' },
            ]}
            rows={variant.previews.map((preview) => ({
              key: preview.businessId,
              cells: {
                location: locationName.get(preview.businessId) ?? 'A location',
                headline: preview.headline ?? '—',
                body: preview.body ?? '—',
                served: preview.served ? 'Yes' : 'No',
              },
            }))}
            empty={<EmptyNotice>No previews.</EmptyNotice>}
          />
        </Panel>
      )}

      <Panel title="Decision">
        <CreativeDecisionForm
          variantId={variant.id}
          status={variant.status}
          canManage={canManage}
          csrfField={<CsrfField />}
        />
      </Panel>
    </>
  );
}
