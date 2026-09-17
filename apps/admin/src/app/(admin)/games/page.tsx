/**
 * The Games section landing (`RPS-7`, feature map §13, §40; P64 · TASK-064).
 *
 * The five §40 children, and one panel §40 gives no node: the asset and skin
 * manager. It is a paragraph naming TASK-102 rather than a child, because the
 * nav catalogue is compared to §40 by a test and an invented child would break
 * the only thing keeping it honest (the P55 rule); and rather than an empty
 * table, because an empty catalogue reads as "there are no skins".
 */

import type { Metadata } from 'next';

import { Panel } from '@/components/panel';
import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Games' };

export default async function GamesSectionPage(): Promise<React.JSX.Element> {
  return (
    <>
      <SectionPage
        path="/games"
        description="The Rock-Paper-Scissors challenge as the platform sees it: the rooms open right now and whether the game server is alive, every result and forfeit, the leaderboards as last built, and what the nightly scan found in the game log. Reading is permission.games.read; the one write, a leaderboard rebuild, is permission.games.manage. The rules are config rows and a cheat finding's decision is its Trust & Safety case."
      />
      <Panel title="Assets and skins">
        <p className="text-sm text-foreground-muted">
          Feature map §13&rsquo;s asset and skin manager — arena themes, hand skins, emotes and the
          coin economy behind them — is <span className="font-mono">RPS-8</span>&rsquo;s virtual
          goods catalogue, which <span className="font-mono">TASK-102</span> builds. Until then
          every seat draws the default arena (
          <span className="font-mono">virtual-goods-stub.ts</span> in each client), and there is
          nothing here to list.
        </p>
      </Panel>
    </>
  );
}
