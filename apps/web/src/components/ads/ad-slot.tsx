/**
 * A sponsored slot on a page (TASK-094a · `ADS-1`, `ADS-2`; feature map §26
 * "Placements: … event page, group page, … product feed", §39 "Pay-to-remove-ads
 * conversion").
 *
 * A Server Component: it asks `GET /ads/serve` for the page's placement and
 * draws what came back, and nothing else decides anything. Three outcomes:
 *
 * - **units** — each labelled "Sponsored" (`AdUnitCard`), with the "Remove ads"
 *   prompt beside them when the serve minted one; the link carries the
 *   prompt's id into the plan screen, whose checkout sends it as `adPromptId`
 *   so the upgrade is attributed to this serve (P92i, q832).
 * - **`adFree`** — the viewer's plan hides advertising, and the slot says so in
 *   one quiet line rather than leaving a gap nobody can explain (P79's note).
 * - **nothing** — no units and not ad-free: nothing is drawn at all. An ads
 *   outage reads as this too (`adSlot` never throws).
 */

import type { Route } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { adSlotOutcome, plansPath } from '@jeiger/contracts';

import { AdUnitCard } from '@/components/ads/ad-unit-card';
import { adSlot, type AdSlotFacts } from '@/lib/server/ads';

export async function AdSlot(facts: AdSlotFacts): Promise<React.JSX.Element | null> {
  const [slot, t] = await Promise.all([adSlot(facts), getTranslations('ads.slot')]);
  const headingId = `ad-slot-${facts.placement}`;
  // The shared rule (TASK-094h): ad-free first, then nothing, then units.
  const outcome = adSlotOutcome(slot);

  if (outcome.kind === 'ad-free') {
    return (
      <p className="text-xs text-foreground-muted" data-testid="ad-free-note">
        {t('adFree')}
      </p>
    );
  }
  if (outcome.kind === 'nothing') return null;

  return (
    <aside
      aria-labelledby={headingId}
      className="flex flex-col gap-2"
      data-testid="ad-slot"
      data-placement={facts.placement}
    >
      <h2 id={headingId} className="sr-only">
        {t('heading')}
      </h2>
      <ul className="flex flex-col gap-2">
        {outcome.units.map((unit) => (
          <li key={unit.impressionId}>
            <AdUnitCard
              unit={unit}
              sponsoredLabel={t('sponsored')}
              ctaLabel={t(`cta.${unit.cta}`)}
              coBrandLabel={
                unit.coBrand === undefined ? undefined : t('coBrand', { name: unit.coBrand.name })
              }
              callLabel={t('call')}
            />
          </li>
        ))}
      </ul>
      {outcome.upgradePrompt === null ? null : (
        <p className="text-xs">
          <Link
            href={plansPath({ promptId: outcome.upgradePrompt.promptId }) as Route}
            className="text-foreground-muted underline underline-offset-2"
            data-testid="remove-ads"
          >
            {t('removeAds')}
          </Link>
        </p>
      )}
    </aside>
  );
}
