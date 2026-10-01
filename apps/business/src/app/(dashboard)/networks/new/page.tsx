/**
 * Found a Pro Network (P100f · `NET-1`, feature map §27 row 2 "create").
 *
 * The form submits to `POST /networks` (`@Requires('network.create')`, flag
 * `pro_networks`), which lands the network `pending` and makes the founder its
 * first Network Admin; the action then opens the new network's console. A
 * refusal — the flag off, or no plan granting the key — comes back as a
 * sentence on the form; nothing here pre-checks either.
 *
 * The logo and header are not on this form: a `network` photo needs a network
 * to belong to, so they are added on its Profile page.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { CreateNetworkForm } from '@/components/networks/network-forms';
import { PageHeader } from '@/components/panel';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('networks.create');
  return { title: t('title') };
}

export default async function NewNetworkPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('networks.create');

  return (
    <main id="main" className="mx-auto w-full max-w-3xl space-y-6 px-4 py-12">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <CreateNetworkForm csrfField={<CsrfField />} />
    </main>
  );
}
