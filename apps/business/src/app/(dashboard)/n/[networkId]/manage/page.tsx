/**
 * Close a Pro Network (P100f · `NET-1`).
 *
 * Terminal: every group in it and every open invitation is let go, and its
 * URL stays taken. The confirmation is required by the Server Action before
 * anything is sent. A network already closed or rejected has nothing to do
 * here, and the page says so rather than drawing a button the API refuses.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { CloseNetworkForm } from '@/components/networks/network-forms';
import { gateNetwork } from '@/components/networks/network-gate';
import { PageHeader, Panel } from '@/components/panel';
import { networkEditable } from '@/lib/network-nav';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('networks.manage');
  return { title: t('title') };
}

export default async function NetworkManagePage({
  params,
}: {
  readonly params: Promise<{ networkId: string }>;
}): Promise<React.JSX.Element> {
  const { networkId } = await params;
  const gate = await gateNetwork(networkId, 'permission.network.manage');
  if (!gate.ok) return gate.page;

  const t = await getTranslations('networks.manage');

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('closeTitle')}>
        {networkEditable(gate.network.status) ? (
          <CloseNetworkForm networkId={networkId} csrfField={<CsrfField />} />
        ) : (
          <p className="text-sm text-foreground-muted">{t('ended')}</p>
        )}
      </Panel>
    </>
  );
}
