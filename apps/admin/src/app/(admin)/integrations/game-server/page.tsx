/**
 * Integrations ▸ Game Server (feature map §36 row 1, §40; P91d · TASK-091d). The
 * `game-server` row of `PROVIDER_CONSOLES`; `ProviderConsolePage` reads and draws it.
 */

import type { Metadata } from 'next';

import {
  ProviderConsolePage,
  type SearchParams,
} from '@/components/integrations/provider-console-page';

export const metadata: Metadata = { title: 'Integrations · Game Server' };

export default async function GameServerPage({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  return <ProviderConsolePage slug="game-server" searchParams={searchParams} />;
}
