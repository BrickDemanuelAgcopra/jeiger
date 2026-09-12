/**
 * Business and licence verification (`BIZ-2`, `VER-2`).
 *
 * The badges a listing earns here are what feature map §7's "Verification
 * badge, Verified License" row is about, and they are decided by an operator —
 * this screen submits evidence and shows where each submission got to.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { Verification } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import {
  VerificationForm,
  VerificationList,
} from '@/components/verification/verification-form';
import { can } from '@/lib/membership';
import { verifications } from '@/lib/server/business';
import { membership } from '@/lib/server/memberships';

const EDIT = 'permission.business.edit';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('verification');
  return { title: t('title') };
}

export default async function VerificationPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('verification')]);
  if (mine === undefined) notFound();
  if (!can(mine, EDIT)) return <PermissionRequired permission={EDIT} />;

  const rows = await verifications(businessId);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('title')}>
        {rows.ok ? (
          <VerificationList rows={rows.data as Verification[]} />
        ) : (
          <ReadNotice reason={rows.reason} />
        )}
      </Panel>
      <Panel title={t('submit')}>
        <VerificationForm businessId={businessId} csrfField={<CsrfField />} />
      </Panel>
    </>
  );
}
