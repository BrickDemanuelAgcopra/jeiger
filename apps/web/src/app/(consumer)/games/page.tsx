/**
 * `/games` — this player's record, badges and history (`RPS-7`; feature map
 * §13 "Game history, stats, badges"; P64 · TASK-064).
 *
 * Three reads, each a narrow route on the module that owns the figures:
 * `GET /games/me/stats`, `GET /games/history`, and the own-profile view for
 * the badges (which are `user_badges`, profile's). The history rows are the
 * arena's own `RpsHistoryRow` over `historyEntryToViewState` — one projection
 * for both clients — and "older games" is a link carrying the API's cursor,
 * so paging is a request rather than a client state.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Button, RpsHistoryRow, RpsStatsGrid } from '@jeiger/ui';
import { historyEntryToViewState, RPS_BADGE_KEYS } from '@jeiger/contracts';

import { myFlagsOf } from '@/lib/server/flags';
import { gameHistory, myGameStats } from '@/lib/server/games';
import { myProfile } from '@/lib/server/profile';
import { COINS_PATH, INVENTORY_PATH, SHOP_PATH } from '@/lib/virtual-goods-view';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('games');
  return { title: t('title'), robots: { index: false, follow: false } };
}

const RPS_BADGES: readonly string[] = RPS_BADGE_KEYS;

export default async function GamesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const rawCursor = params['cursor'];
  const cursor = typeof rawCursor === 'string' && rawCursor.length > 0 ? rawCursor : undefined;

  const [t, locale, profile, stats, history, flags] = await Promise.all([
    getTranslations('games'),
    getLocale(),
    myProfile(),
    myGameStats(),
    gameHistory(cursor),
    // P102c: the shop is linked only where the economy is on for this viewer;
    // its pages still say so themselves when `can()` refuses.
    myFlagsOf(['virtual_goods']),
  ]);

  if (profile === null || stats === null || history === null) {
    redirect(`/login?next=${encodeURIComponent('/games')}`);
  }

  const me = { name: profile.displayName ?? t('title') };
  const badges = profile.badges.filter(
    (badge) => badge.status === 'active' && RPS_BADGES.includes(badge.badgeKey),
  );
  const when = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' });
  const statLabels = {
    played: t('stats.played'),
    wins: t('stats.wins'),
    losses: t('stats.losses'),
    forfeitsGiven: t('stats.forfeitsGiven'),
    forfeitsTaken: t('stats.forfeitsTaken'),
    fallbacks: t('stats.fallbacks'),
    currentStreak: t('stats.currentStreak'),
    bestStreak: t('stats.bestStreak'),
  };

  return (
    <div className="flex max-w-2xl flex-col gap-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="type-h1">{t('title')}</h1>
          <p className="type-body-sm text-foreground-muted">{t('description')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="secondary" size="sm">
            <Link href="/games/leaderboard">{t('leaderboardLink')}</Link>
          </Button>
          <Button asChild variant="secondary" size="sm">
            <Link href="/games/practice" data-testid="games-practice-link">
              {t('practiceLink')}
            </Link>
          </Button>
          {flags.virtual_goods ? (
            <>
              <Button asChild variant="secondary" size="sm">
                <Link href={SHOP_PATH}>{t('shopLink')}</Link>
              </Button>
              <Button asChild variant="secondary" size="sm">
                <Link href={INVENTORY_PATH}>{t('inventoryLink')}</Link>
              </Button>
              <Button asChild variant="secondary" size="sm">
                <Link href={COINS_PATH}>{t('coinsLink')}</Link>
              </Button>
            </>
          ) : null}
        </div>
      </div>

      <section aria-labelledby="games-stats" className="flex flex-col gap-3">
        <h2 id="games-stats" className="type-h2">
          {t('statsHeading')}
        </h2>
        <RpsStatsGrid stats={stats} labels={statLabels} />
      </section>

      <section aria-labelledby="games-badges" className="flex flex-col gap-3">
        <h2 id="games-badges" className="type-h2">
          {t('badgesHeading')}
        </h2>
        {badges.length === 0 ? (
          <p className={glassPanel('type-body-sm text-foreground-muted p-4')}>{t('noBadges')}</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {badges.map((badge) => (
              <li key={badge.badgeKey}>
                <Badge tone="ember">{badge.label}</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="games-history" className="flex flex-col gap-3">
        <h2 id="games-history" className="type-h2">
          {t('historyHeading')}
        </h2>
        {history.items.length === 0 ? (
          <p className={glassPanel('type-body-sm text-foreground-muted p-4')}>{t('empty')}</p>
        ) : (
          <div className={glassPanel('flex flex-col')}>
            {history.items.map((entry) => (
              <RpsHistoryRow
                key={entry.gameId}
                state={historyEntryToViewState(entry, { me })}
                when={entry.decidedAt === null ? undefined : when.format(new Date(entry.decidedAt))}
                data-testid={`history-row-${entry.gameId}`}
              />
            ))}
          </div>
        )}
        {history.nextCursor !== null ? (
          <Button asChild variant="secondary" size="sm" className="self-start">
            <Link href={`/games?cursor=${encodeURIComponent(history.nextCursor)}`}>
              {t('more')}
            </Link>
          </Button>
        ) : null}
      </section>
    </div>
  );
}
