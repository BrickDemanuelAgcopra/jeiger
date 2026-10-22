/**
 * `/dating/discover` — "Recommended for You" (P72 · `DATE-3`; feature map §15).
 *
 * The day's set is `GET /me/dating/discover`: drawn once per Discover day (the
 * local date of the last `discover.refresh_time`) and stored, so this page only
 * renders it. A person already acted on since the set was drawn is `open:
 * false` and is shown without actions. Behind the `discover` flag, seeded off:
 * a refusal is the section's notice, not an error.
 */

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { DatingHeader, RefusedSection } from '@/components/dating/dating-header';
import { PersonActions } from '@/components/dating/person-actions';
import { PersonCardView } from '@/components/dating/person-card-view';
import { creditsOf } from '@/lib/dating-view';
import { csrfToken } from '@/lib/server/csrf';
import { photoSafetyByKey } from '@/lib/server/photo-safety';
import { discover, isRefused, personCards, wallet } from '@/lib/server/dating';
import { hasSessionCookie } from '@/lib/server/session';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dating.discover');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function DiscoverPage(): Promise<React.JSX.Element> {
  const [t, signedIn, csrf] = await Promise.all([
    getTranslations('dating.discover'),
    hasSessionCookie(),
    csrfToken(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/dating/discover')}`);

  const [set, walletView] = await Promise.all([discover(), wallet()]);
  const header = <DatingHeader title={t('title')} intro={t('intro')} current="/dating/discover" />;

  if (set === null || isRefused(set)) {
    return (
      <>
        {header}
        {set === null ? (
          <p className="text-sm">{t('unavailable')}</p>
        ) : (
          <RefusedSection refused={set} feature={t('title')} />
        )}
      </>
    );
  }

  const view = walletView === null || isRefused(walletView) ? null : walletView;
  const credits = { superswipe: creditsOf(view, 'superswipe'), note: creditsOf(view, 'note') };
  const cards = await personCards(set.items);
  const photoSafety = await photoSafetyByKey(
    cards.flatMap((entry) =>
      entry.photo === null
        ? []
        : [
            {
              key: entry.userId,
              mediaId: entry.photo.mediaId,
              sensitive: entry.photo.sensitive,
              ownerUserId: entry.userId,
            },
          ],
    ),
  );
  const open = new Map(set.items.map((item) => [item.userId, item.open]));

  return (
    <>
      {header}
      <p className="type-caption text-foreground-subtle">
        {t('refreshes', { at: new Date(set.refreshesAt) })}
      </p>
      {set.reason === 'no_location' ? (
        <p className={glassPanel('p-4 text-sm')}>{t('noLocation')}</p>
      ) : cards.length === 0 ? (
        <p className={glassPanel('p-4 text-sm')}>{t('empty')}</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2" aria-label={t('listLabel')}>
          {cards.map((card) => (
            <li key={card.userId}>
              <PersonCardView person={card} photoSafety={photoSafety.get(card.userId)}>
                {open.get(card.userId) === true ? (
                  <PersonActions
                    userId={card.userId}
                    name={card.name ?? t('someone')}
                    csrf={csrf}
                    credits={credits}
                    passLabel="notForMe"
                  />
                ) : (
                  <p className="type-caption text-foreground-subtle">{t('done')}</p>
                )}
              </PersonCardView>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
