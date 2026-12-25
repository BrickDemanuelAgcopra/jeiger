/**
 * `/games/practice` — Rock-Paper-Scissors against the house, with nothing at
 * stake (PRD §12 q1345).
 *
 * The real arena's face-off — the hall, the ring of coins, the keys and the
 * explosion (q1502) — can otherwise only be seen inside a Date Event's challenge, which
 * needs two people and a match. This page draws the same components; each
 * round is resolved on the server (`playPracticeRound`) and nothing is
 * stored. Signed-in only, like the arena itself.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { PracticeArena } from '@/components/rps-practice/practice-arena';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('games.practice');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function PracticePage(): Promise<React.JSX.Element> {
  const [t, signedIn] = await Promise.all([getTranslations('games.practice'), hasSessionCookie()]);

  // The cookie read above makes this page dynamic, so the clock may be read now.
  const now = new Date().getTime();

  if (!signedIn) {
    return (
      <div className="flex max-w-xl flex-col gap-4" data-testid="practice-signed-out">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('signedOut')}</p>
        <Button asChild className="self-start">
          <Link href={`/login?next=${encodeURIComponent('/games/practice')}`}>{t('signIn')}</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('description')}</p>
      </div>
      <PracticeArena now={now} />
    </div>
  );
}
