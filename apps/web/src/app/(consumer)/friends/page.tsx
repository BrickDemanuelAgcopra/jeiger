/**
 * `/friends` — friends, requests and what they have been doing (`SOC-1`, §19).
 *
 * ## The whole surface is behind `friends_enabled`, which ships off
 *
 * `FriendsController` calls `assertEnabled` on every route, so a deployment
 * that has not switched the flag on gets "not available here" rather than an
 * empty list — which would be a lie to somebody who has friends.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { PeopleList, type PersonEntry } from '@/components/social/people-list';
import { csrfToken } from '@/lib/server/csrf';
import { friendRequests, friends, peopleIn } from '@/lib/server/social';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('social');
  return { title: t('friendsTitle'), robots: { index: false, follow: false } };
}

export default async function FriendsPage(): Promise<React.JSX.Element> {
  const [t, signedIn, accepted, pending, csrf] = await Promise.all([
    getTranslations('social'),
    hasSessionCookie(),
    friends(),
    friendRequests(),
    csrfToken(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent('/friends')}`);
  }

  if (accepted.kind === 'unavailable') {
    return (
      <div className="flex max-w-2xl flex-col gap-4">
        <h1 className="type-h1">{t('friendsTitle')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('unavailable')}</p>
      </div>
    );
  }

  const pendingRows = pending.kind === 'ok' ? pending.items : [];
  const people = await peopleIn([
    ...accepted.items.map((row) => row.userId),
    ...pendingRows.map((row) => row.userId),
  ]);

  const friendEntries: PersonEntry[] = accepted.items.map((row) => ({
    userId: row.userId,
    kind: 'friend',
  }));

  /*
   * The same row means two different things depending on who opened it, and
   * `requestedBy` is the only thing that says which: the person who did not ask
   * is offered accept and decline, and the one who did is offered cancel.
   */
  const requestEntries: PersonEntry[] = pendingRows.map((row) => ({
    userId: row.userId,
    kind: row.requestedBy === row.userId ? 'incoming' : 'outgoing',
  }));

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('friendsTitle')}</h1>
        <nav aria-label={t('sectionsLabel')} className="flex gap-2">
          <Button asChild variant="secondary" size="sm">
            <Link href="/friends/nearby">{t('nearbyTitle')}</Link>
          </Button>
          <Button asChild variant="secondary" size="sm">
            <Link href="/following">{t('followingTitle')}</Link>
          </Button>
        </nav>
      </div>

      <section
        aria-labelledby="requests-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="requests-heading" className="type-h3">
          {t('requestsHeading')}
        </h2>
        <PeopleList
          entries={requestEntries}
          people={people}
          csrf={csrf}
          emptyLabel={t('noRequests')}
          listLabel={t('requestsHeading')}
        />
      </section>

      <section
        aria-labelledby="friends-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="friends-heading" className="type-h3">
          {t('friendsHeading')}
        </h2>
        <PeopleList
          entries={friendEntries}
          people={people}
          csrf={csrf}
          emptyLabel={t('noFriends')}
          listLabel={t('friendsHeading')}
        />
      </section>
    </div>
  );
}
