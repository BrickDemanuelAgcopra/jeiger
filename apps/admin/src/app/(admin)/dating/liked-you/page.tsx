/**
 * Dating ▸ Liked You (`DATE-2`; feature map §15 "Feature flag, paywall
 * display rules, ranking"; P74).
 *
 * Nothing on this screen is a config row: the surface is the `liked_you` flag,
 * the paywall is the `dating.liked_you.full` plan cell, and the ranking —
 * Notes and SuperSwipes one tier first — is a rule of the read itself (PRD §12
 * q393). What the blurred shape carries is a privacy boundary in contracts,
 * not a setting (q394), and the page says so rather than offering a switch.
 */

import type { Metadata } from 'next';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FlagStates, GrantList, Key } from '@/components/dating/rule-panels';
import { DATING_CONSOLES } from '@/lib/dating-consoles';
import { consumableRules } from '@/lib/server/dating';
import { listFlags } from '@/lib/server/flags';

export const metadata: Metadata = { title: 'Liked You' };

export default async function LikedYouPage(): Promise<React.JSX.Element> {
  const [rules, flags] = await Promise.all([consumableRules(), listFlags()]);

  return (
    <>
      <PageHeader
        title="Liked You"
        description="Who has liked a dater already: the full grid for the plans that grant it, a count and nothing identifying for everybody else."
      />

      <Panel title="Paywall display rules" description="GET /admin/dating/consumable-rules.">
        {rules.ok ? (
          <div className="space-y-2 text-sm text-foreground-muted">
            <p>
              A dater whose plan grants <Key>{rules.data.likedYou.full}</Key> sees the full grid —
              people, their Notes, the basic filters, a cursor. Everybody else sees the{' '}
              <strong>blurred shape</strong>: a count, and each like&rsquo;s signal and instant,
              with no identifying fact at all. That is a different response, not a blur the client
              applies, and a strict schema refuses a blurred answer carrying a person (PRD §12 q394)
              — so it is not configurable here.
            </p>
            <p>
              Ranking: Notes and SuperSwipes one tier ahead of plain likes (PRD §12 q393). Liking
              back is an ordinary swipe and matches at once.
            </p>
          </div>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <FlagStates flags={DATING_CONSOLES['liked-you'].flags} result={flags} />
      <GrantList grants={DATING_CONSOLES['liked-you'].grants} />
    </>
  );
}
