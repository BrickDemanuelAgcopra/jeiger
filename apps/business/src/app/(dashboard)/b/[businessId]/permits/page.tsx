/**
 * Permits — the seller permits a business files once (TASK-295 · `BIZ-12` D,
 * PDD §8.15 D), patterned on Shopee PH's Permit Management.
 *
 * An FDA LTO or a Mayor's permit stands behind every product whose type needs
 * it, so it is filed here, beside Verification, under the listing's own
 * permission (`permission.business.edit`, the key every route of
 * `/businesses/:id/permits` asks). A product's certifications (FDA CPR, NMIS,
 * DTI PS/ICC…) are filed on the product's own page.
 *
 * Each filing is reviewed by JEIGER (`reviewing → approved | rejected`); the
 * business may withdraw one, and a withdrawn approved permit takes the live
 * products that needed it back to draft. The proofs are private: this team and
 * the reviewers see them, a shopper sees only the kind and number.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { permitKindsAt, permitToday } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { BusinessPermitsList, PermitFileForm } from '@/components/permits/permit-forms';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';
import { businessPermits } from '@/lib/server/permits';

const EDIT = 'permission.business.edit';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('permits');
  return { title: t('title') };
}

export default async function PermitsPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('permits')]);
  if (mine === undefined) notFound();
  if (!can(mine, EDIT)) return <PermissionRequired permission={EDIT} />;

  const rows = await businessPermits(businessId);
  // The UTC day the API judges expiry on (`permitToday`), read after the
  // request's own dynamic reads.
  const today = permitToday(new Date());

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('sellerPermits')}>
        {rows.ok ? (
          <BusinessPermitsList
            businessId={businessId}
            permits={rows.data}
            today={today}
            csrfField={<CsrfField />}
          />
        ) : (
          <ReadNotice reason={rows.reason} />
        )}
      </Panel>
      <Panel title={t('fileSeller')}>
        <PermitFileForm
          businessId={businessId}
          level="business"
          kinds={permitKindsAt('business')}
          csrfField={<CsrfField />}
        />
      </Panel>
    </>
  );
}
