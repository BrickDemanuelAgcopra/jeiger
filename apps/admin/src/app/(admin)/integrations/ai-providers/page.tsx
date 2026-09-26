/**
 * Integrations ▸ AI Providers (feature map §36 row 1, §40; P91d · TASK-091d). The
 * `ai-providers` row of `PROVIDER_CONSOLES`; `ProviderConsolePage` reads and draws it.
 */

import type { Metadata } from 'next';

import {
  ProviderConsolePage,
  type SearchParams,
} from '@/components/integrations/provider-console-page';

export const metadata: Metadata = { title: 'Integrations · AI Providers' };

export default async function AiProvidersPage({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  return <ProviderConsolePage slug="ai-providers" searchParams={searchParams} />;
}
