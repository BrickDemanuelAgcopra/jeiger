/**
 * `/dating/matches` — your matches (P72 · `DATE-4`, `DATE-6`; feature map §15).
 *
 * `GET /me/dating/matches` is the whole truth of each card: who moves first,
 * the deadline (a passed one already reads `expired`), a pause, the other
 * person's Away status, and what extend and rematch would answer. The page adds
 * only what a match row cannot carry — the other person's public card, the
 * Away status's label (`snooze_statuses`) and the report reasons an unmatch can
 * file with.
 *
 * Suggest a Date is the `suggest_a_date` flag **and** this person's arm of the
 * `suggest_a_date` experiment (TASK-105c, q1076): `hidden` holds the button
 * back. The arm is shown — and its exposure posted — where the button would
 * be, so only when at least one match is active.
 */

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { DatingHeader, RefusedSection } from '@/components/dating/dating-header';
import { MatchCard } from '@/components/dating/match-card';
import { ExposureBeacon } from '@/components/experiments/exposure-beacon';
import { suggestADateOffered } from '@/lib/experiment-arms';
import { reportReasons } from '@/lib/server/content';
import { csrfToken } from '@/lib/server/csrf';
import { isRefused, matches, personCards, snoozeStatusLabels } from '@/lib/server/dating';
import { myArmOf } from '@/lib/server/experiments';
import { myFlagsOf } from '@/lib/server/flags';
import { hasSessionCookie } from '@/lib/server/session';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dating.matches');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function MatchesPage(): Promise<React.JSX.Element> {
  const [t, signedIn, csrf] = await Promise.all([
    getTranslations('dating.matches'),
    hasSessionCookie(),
    csrfToken(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/dating/matches')}`);

  const [page, labels, reasons, flags, suggestArm] = await Promise.all([
    matches(),
    snoozeStatusLabels(),
    reportReasons('user'),
    myFlagsOf(['suggest_a_date']),
    myArmOf('suggest_a_date'),
  ]);
  const header = <DatingHeader title={t('title')} intro={t('intro')} current="/dating/matches" />;

  if (page === null || isRefused(page)) {
    return (
      <>
        {header}
        {page === null ? (
          <p className="text-sm">{t('unavailable')}</p>
        ) : (
          <RefusedSection refused={page} feature={t('title')} />
        )}
      </>
    );
  }

  const cards = await personCards(page.items.map((item) => ({ userId: item.otherUserId })));
  const byId = new Map(cards.map((card) => [card.userId, card]));
  const now = new Date().toISOString();
  const suggestable = suggestADateOffered(flags.suggest_a_date, suggestArm);
  const armShown = suggestArm !== null && page.items.some((item) => item.status === 'active');

  return (
    <>
      {header}
      {armShown ? <ExposureBeacon surface="suggest_a_date" /> : null}
      {page.items.length === 0 ? (
        <p className={glassPanel('p-4 text-sm')} data-testid="no-matches">
          {t('none')}
        </p>
      ) : (
        <ul className="flex flex-col gap-4" aria-label={t('listLabel')}>
          {page.items.map((item) => {
            const statusKey = item.counterpartAway?.statusKey ?? null;
            return (
              <li key={item.id}>
                <MatchCard
                  match={item}
                  person={byId.get(item.otherUserId) ?? null}
                  awayLabel={statusKey === null ? null : (labels.get(statusKey) ?? null)}
                  reportReasons={reasons.map((reason) => ({
                    key: reason.key,
                    label: reason.label,
                  }))}
                  csrf={csrf}
                  now={now}
                  suggestable={suggestable}
                />
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
