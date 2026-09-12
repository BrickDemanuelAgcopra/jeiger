/**
 * Claim a business already on JEIGER (`BIZ-2`, feature map §8).
 *
 * Approving a claim grants `business.owner` at the listing and sets
 * `owner_user_id` in the same transaction — which is why this listing appears
 * in the picker the moment the decision lands, with no further step.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { ClaimBusinessForm } from '@/components/onboarding/business-forms';
import { PageHeader, Panel } from '@/components/panel';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('picker');
  return { title: t('claim') };
}

export default async function ClaimBusinessPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('picker');

  return (
    <>
      <PageHeader title={t('claim')} description={t('emptyBody')} />
      <Panel title={t('claim')}>
        <ClaimBusinessForm csrfField={<CsrfField />} />
      </Panel>
    </>
  );
}
