/**
 * Integrations ▸ POS/CRM (feature map §36 row 1, §40; P91d · TASK-091d). The
 * `pos-crm` row of `PROVIDER_CONSOLES`; `ProviderConsolePage` reads and draws it.
 */

import type { Metadata } from 'next';

import {
  ProviderConsolePage,
  type SearchParams,
} from '@/components/integrations/provider-console-page';

export const metadata: Metadata = { title: 'Integrations · POS/CRM' };

export default async function PosCrmPage({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  return <ProviderConsolePage slug="pos-crm" searchParams={searchParams} />;
}
