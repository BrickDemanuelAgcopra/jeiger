/**
 * A Pro Network's profile: name, URL, description, website, links, logo and
 * header (P100f · `NET-1`, feature map §27 row 2 "profile, logo, header,
 * description, links").
 *
 * Two forms on one page, because they are two writes the API judges
 * differently: the profile against the group rules, the images against
 * ownership (`media_not_owned`). Neither is drawn for a closed or rejected
 * network, which the API refuses to change.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { NetworkImagesForm, NetworkProfileForm } from '@/components/networks/network-forms';
import { gateNetwork } from '@/components/networks/network-gate';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { networkEditable } from '@/lib/network-nav';
import { toPhotoOptions } from '@/lib/server/media';
import { networkDetail, networkGallery } from '@/lib/server/networks';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('networks.profile');
  return { title: t('title') };
}

export default async function NetworkProfilePage({
  params,
}: {
  readonly params: Promise<{ networkId: string }>;
}): Promise<React.JSX.Element> {
  const { networkId } = await params;
  const gate = await gateNetwork(networkId, 'permission.network.manage');
  if (!gate.ok) return gate.page;

  const [t, detail, photos] = await Promise.all([
    getTranslations('networks.profile'),
    networkDetail(networkId),
    networkGallery(networkId),
  ]);

  if (!detail.ok) {
    return (
      <>
        <PageHeader title={t('title')} description={t('subtitle')} />
        <ReadNotice reason={detail.reason} />
      </>
    );
  }

  if (!networkEditable(detail.data.status)) {
    return (
      <>
        <PageHeader title={t('title')} description={t('subtitle')} />
        <p className="text-sm text-foreground-muted">{t('locked')}</p>
      </>
    );
  }

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('details')}>
        <NetworkProfileForm network={detail.data} csrfField={<CsrfField />} />
      </Panel>
      <Panel title={t('images')}>
        <NetworkImagesForm
          network={detail.data}
          photos={photos.ok ? toPhotoOptions(photos.data) : []}
          csrfField={<CsrfField />}
        />
      </Panel>
    </>
  );
}
