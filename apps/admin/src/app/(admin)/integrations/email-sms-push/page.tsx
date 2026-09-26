/**
 * Integrations ▸ Email/SMS/Push (feature map §36 row 1, §40; P91d · TASK-091d). The
 * `email-sms-push` row of `PROVIDER_CONSOLES`; `ProviderConsolePage` reads and draws it.
 */

import type { Metadata } from 'next';

import {
  ProviderConsolePage,
  type SearchParams,
} from '@/components/integrations/provider-console-page';

export const metadata: Metadata = { title: 'Integrations · Email/SMS/Push' };

export default async function EmailSmsPushPage({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  return <ProviderConsolePage slug="email-sms-push" searchParams={searchParams} />;
}
