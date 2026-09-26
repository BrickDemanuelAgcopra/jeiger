/**
 * Integrations ▸ Zoom (feature map §36 row 1, §40; P91d · TASK-091d). The
 * `zoom` row of `PROVIDER_CONSOLES`; `ProviderConsolePage` reads and draws it.
 */

import type { Metadata } from 'next';

import {
  ProviderConsolePage,
  type SearchParams,
} from '@/components/integrations/provider-console-page';

export const metadata: Metadata = { title: 'Integrations · Zoom' };

export default async function ZoomPage({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  return <ProviderConsolePage slug="zoom" searchParams={searchParams} />;
}
