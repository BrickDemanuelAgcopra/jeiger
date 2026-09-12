/**
 * The venue block (`BIZ-4`, feature map §7's venue row).
 *
 * ## Two gates, two different refusals
 *
 * `permission.business.edit` decides whether *this person* may edit it, and
 * `@Requires('venue.book')` at the API decides whether *this listing* may be a
 * venue at all — PDD §6 step 3 asks the category registry, so a dentist is
 * refused with `reason: 'mode'` and no code here knows what a dentist is.
 *
 * The `<Gate>` renders the third case: a plan that does not include venue
 * bookings gets an upgrade prompt rather than a form that saves and then
 * refuses. A category refusal is not something `can()` can pre-answer without
 * the listing's categories on the request, so it arrives as the action's error
 * — which is the honest place for it.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { VenueForm } from '@/components/venue/venue-form';
import { Gate } from '@/components/can/gate';
import { can } from '@/lib/membership';
import { businessDetail } from '@/lib/server/business';
import { can as serverCan } from '@/lib/server/can';
import { membership } from '@/lib/server/memberships';

const EDIT = 'permission.business.edit';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('venue');
  return { title: t('title') };
}

export default async function VenuePage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('venue')]);
  if (mine === undefined) notFound();
  if (!can(mine, EDIT)) return <PermissionRequired permission={EDIT} />;

  const [detail, decision] = await Promise.all([
    businessDetail(businessId),
    // Resolved on the server so the first paint is right — the gate below takes
    // it as `initial` and makes no request of its own.
    serverCan('venue.book'),
  ]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('capable')}>
        {detail.ok ? (
          <Gate
            feature="venue.book"
            initial={decision}
            upgrade={<p className="text-sm text-foreground-muted">{t('upgrade')}</p>}
          >
            <VenueForm
              businessId={businessId}
              venueCapable={detail.data.venueCapable}
              venueCapacity={detail.data.venueCapacity}
              pricing={detail.data.venuePricing as Record<string, unknown> | null}
              availability={detail.data.venueAvailability as Record<string, unknown> | null}
              csrfField={<CsrfField />}
            />
          </Gate>
        ) : (
          <ReadNotice reason={detail.reason} />
        )}
      </Panel>
    </>
  );
}
