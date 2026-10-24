/**
 * `/games/leaderboard` — a board as last built (`RPS-7`; feature map §13
 * "leaderboard"; P64 · TASK-064).
 *
 * Period and board are a GET form, so the URL is the choice; the API answers
 * the viewer's own rank, whether they opted out, and which country's board
 * is theirs — and a privacy decision the API made (`viewer.hidden`) is
 * rendered as a sentence, never as an absence (the P51 rule).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Button, RpsLeaderboardTable, Select } from '@jeiger/ui';
import { LEADERBOARD_PERIODS } from '@jeiger/contracts';

import { leaderboard } from '@/lib/server/games';
import { myProfile } from '@/lib/server/profile';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('games.leaderboard');
  return { title: t('title'), robots: { index: false, follow: false } };
}

const COUNTRY = /^[A-Za-z]{2}$/u;

export default async function LeaderboardPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const rawPeriod = one(params['period']);
  const period = LEADERBOARD_PERIODS.find((value) => value === rawPeriod) ?? 'weekly';
  const rawRegion = one(params['region']);
  const region =
    rawRegion !== undefined && COUNTRY.test(rawRegion) ? rawRegion.toUpperCase() : null;

  const [t, locale, profile, board] = await Promise.all([
    getTranslations('games.leaderboard'),
    getLocale(),
    myProfile(),
    leaderboard(period, region),
  ]);

  if (profile === null || board === null) {
    redirect(`/login?next=${encodeURIComponent('/games/leaderboard')}`);
  }

  const built = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const regionOptions = [
    { value: '', label: t('region.global') },
    ...(board.viewer.region === null
      ? []
      : [{ value: board.viewer.region, label: t('region.mine', { region: board.viewer.region }) }]),
    // A country the viewer typed into the URL is kept as a choice so the form round-trips.
    ...(region !== null && region !== board.viewer.region
      ? [{ value: region, label: region }]
      : []),
  ];

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="type-h1">{t('title')}</h1>
          <p className="type-body-sm text-foreground-muted">{t('description')}</p>
        </div>
        <Button asChild variant="secondary" size="sm">
          <Link href="/games">{t('backLabel')}</Link>
        </Button>
      </div>

      <form className="flex flex-wrap items-end gap-2" aria-label={t('title')}>
        <Select
          name="period"
          label={t('periodLabel')}
          defaultValue={period}
          options={LEADERBOARD_PERIODS.map((value) => ({ value, label: t(`period.${value}`) }))}
        />
        <Select
          name="region"
          label={t('regionLabel')}
          defaultValue={region ?? ''}
          options={regionOptions}
        />
        <Button type="submit" size="sm" variant="secondary">
          {t('apply')}
        </Button>
      </form>

      <section aria-labelledby="board-heading" className="flex flex-col gap-3">
        <h2 id="board-heading" className="type-h2">
          {`${t(`period.${period}`)} · ${region ?? t('region.global')}`}
        </h2>

        {board.viewer.hidden ? (
          <output className="type-body-sm text-foreground-muted">{t('hidden')}</output>
        ) : board.viewer.rank !== null ? (
          <p className="type-body-sm text-foreground">
            {t('yourRank', { rank: board.viewer.rank })}
          </p>
        ) : (
          <p className="type-body-sm text-foreground-muted">{t('unranked')}</p>
        )}

        {board.computedAt === null ? (
          <p className="type-body-sm text-foreground-muted">{t('notBuilt')}</p>
        ) : board.entries.length === 0 ? (
          <p className={glassPanel('type-body-sm text-foreground-muted p-4')}>{t('empty')}</p>
        ) : (
          <div className={glassPanel('overflow-x-auto')}>
            <RpsLeaderboardTable
              entries={board.entries}
              viewerId={profile.userId}
              caption={`${t(`period.${period}`)} · ${region ?? t('region.global')}`}
              labels={{
                rank: t('columns.rank'),
                player: t('columns.player'),
                wins: t('columns.wins'),
                played: t('columns.played'),
                winRate: t('columns.winRate'),
                you: t('columns.you'),
              }}
            />
          </div>
        )}
        {board.computedAt !== null ? (
          <p className="type-caption text-foreground-subtle">
            {t('computedAt', { when: built.format(new Date(board.computedAt)) })}
          </p>
        ) : null}
      </section>
    </div>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
