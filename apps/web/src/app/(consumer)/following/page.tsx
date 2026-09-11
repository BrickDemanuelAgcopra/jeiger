/**
 * `/following` — who and what this account follows (`SOC-1`, feature map §19).
 *
 * A follow target is a person, a collection or a business, and the three are
 * one list because that is one row in the feature map. Only the person rows
 * resolve a name here; the other two are named by their own modules and are
 * shown by id until there is a read that resolves them — the same batch-read
 * gap PRD §12 records for media and for collection entries.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { PeopleList, type PersonEntry } from '@/components/social/people-list';
import { csrfToken } from '@/lib/server/csrf';
import { follows, peopleIn } from '@/lib/server/social';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('social');
  return { title: t('followingTitle'), robots: { index: false, follow: false } };
}

export default async function FollowingPage(): Promise<React.JSX.Element> {
  const [t, signedIn, result, csrf] = await Promise.all([
    getTranslations('social'),
    hasSessionCookie(),
    follows(),
    csrfToken(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent('/following')}`);
  }

  const rows = result.kind === 'ok' ? result.items : [];
  const userRows = rows.filter((row) => row.targetType === 'user');
  const people = await peopleIn(userRows.map((row) => row.targetId));

  const entries: PersonEntry[] = rows.map((row) => ({
    userId: row.targetId,
    kind: 'follow',
    targetType: row.targetType,
    detail: t(`targets.${row.targetType}`),
  }));

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('followingTitle')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/friends">{t('backToFriends')}</Link>
        </Button>
      </div>

      <PeopleList
        entries={entries}
        people={people}
        csrf={csrf}
        emptyLabel={t('noFollows')}
        listLabel={t('followingTitle')}
      />
    </div>
  );
}
