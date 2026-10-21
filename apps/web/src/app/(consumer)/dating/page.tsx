/**
 * `/dating` — the People deck (P72 · `DATE-1`, `DATE-2`, `DATE-5`; feature map §15).
 *
 * ## One card at a time, the API's order
 *
 * `GET /me/dating/candidates` answers ids in the engine's ranking; the page
 * draws the first and says how many are behind it. A like or a pass revalidates
 * `/dating`, the API excludes the person just swiped (in the query *and* on the
 * cached page, P65), and the next render's first card is the next person — so
 * the deck never holds state the server does not.
 *
 * ## What surrounds the card
 *
 * The like quota (`GET /me/dating/swipes`: remaining, when it resets, or
 * unlimited), Backtrack as a button or an upgrade prompt from the same read's
 * `can()` peek, the wallet's SuperSwipe/Note/Spotlight credits (`GET /me/wallet`)
 * and Spotlight's running window. Each read that fails leaves its own section
 * out; only the candidates read decides whether there is a deck at all.
 *
 * ## The Bee pilot's two arms are drawn here
 *
 * `GET /me/dating/bee` (TASK-105c · `DATE-7`) answers whether this person is
 * offered Bee — the `bee` arm of the `bee_pilot` experiment inside the
 * pilot's invite list and countries — and records their exposure to whichever
 * arm they are in, because this page is where both arms render: the deck
 * alone (`swipe`) or Bee's invitation above it (`bee`).
 */

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { DatingHeader, RefusedSection } from '@/components/dating/dating-header';
import { BeeInvite } from '@/components/dating/bee-invite';
import { BacktrackButton, SpotlightPanel } from '@/components/dating/deck-controls';
import { PersonActions } from '@/components/dating/person-actions';
import { PersonCardView } from '@/components/dating/person-card-view';
import { UpgradeNotice } from '@/components/dating/upgrade-notice';
import { creditsOf } from '@/lib/dating-view';
import { csrfToken } from '@/lib/server/csrf';
import { photoSafetyByKey } from '@/lib/server/photo-safety';
import {
  beeHome,
  candidates,
  isRefused,
  personCards,
  spotlight,
  swipeStatus,
  wallet,
} from '@/lib/server/dating';
import { hasSessionCookie } from '@/lib/server/session';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dating.deck');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function DatingDeckPage(): Promise<React.JSX.Element> {
  const [t, signedIn, csrf] = await Promise.all([
    getTranslations('dating.deck'),
    hasSessionCookie(),
    csrfToken(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/dating')}`);

  const [page, status, walletView, spot, bee] = await Promise.all([
    candidates(),
    swipeStatus(),
    wallet(),
    spotlight(),
    // Bee is an extra on this page: its failure leaves the invitation out, never the deck.
    beeHome().catch(() => null),
  ]);
  const beeInvite =
    bee === null || isRefused(bee) || !bee.offered ? null : <BeeInvite complete={bee.complete} />;
  const now = new Date();

  const view = walletView === null || isRefused(walletView) ? null : walletView;
  const credits = { superswipe: creditsOf(view, 'superswipe'), note: creditsOf(view, 'note') };

  const header = <DatingHeader title={t('title')} intro={t('intro')} current="/dating" />;

  if (page === null || isRefused(page)) {
    return (
      <>
        {header}
        {beeInvite}
        {page === null ? (
          <p className="text-sm">{t('unavailable')}</p>
        ) : (
          <RefusedSection refused={page} feature={t('title')} />
        )}
      </>
    );
  }

  const first = page.items[0];
  const [card] = first === undefined ? [] : await personCards([first]);
  /*
   * The cover's controls, when the card's photograph is covered (`MED-1`).
   * `ownerUserId` is the candidate: a `profile` item belongs to an account, so
   * **block** has somebody on the other end of it here — which is what makes
   * this the surface where all four of §17 row 4's affordances are true.
   */
  const photoSafety = await photoSafetyByKey(
    card?.photo == null
      ? []
      : [
          {
            key: card.userId,
            mediaId: card.photo.mediaId,
            sensitive: card.photo.sensitive,
            ownerUserId: card.userId,
          },
        ],
  );
  const quota = status === null || isRefused(status) ? null : status.likes;
  const back = status === null || isRefused(status) ? null : status.backtrack;

  return (
    <>
      {header}
      {beeInvite}

      {quota === null ? null : (
        <p className="type-body-sm" data-testid="like-quota">
          {quota.unlimited
            ? t('likesUnlimited')
            : quota.remaining === null
              ? t('likesUnconfigured')
              : quota.resetsAt === null
                ? t('likesLeft', { count: quota.remaining })
                : t('likesLeftUntil', { count: quota.remaining, at: new Date(quota.resetsAt) })}
        </p>
      )}

      {page.reason === 'no_location' ? (
        <p className={glassPanel('p-4 text-sm')}>{t('noLocation')}</p>
      ) : card === undefined ? (
        <p className={glassPanel('p-4 text-sm')} data-testid="deck-empty">
          {t('empty')}
        </p>
      ) : (
        <PersonCardView person={card} photoSafety={photoSafety.get(card.userId)}>
          <PersonActions
            userId={card.userId}
            name={card.name ?? t('someone')}
            csrf={csrf}
            credits={credits}
          />
        </PersonCardView>
      )}

      {page.items.length > 1 ? (
        <p className="type-caption text-foreground-subtle">
          {t('behind', { count: page.items.length - 1 })}
        </p>
      ) : null}

      {back === null ? null : back.allowed ? (
        <BacktrackButton csrf={csrf} undoable={back.undoable !== null} />
      ) : (
        <UpgradeNotice feature={t('backtrack')} reason={back.reason} />
      )}

      {spot === null || isRefused(spot) ? null : (
        <SpotlightPanel
          csrf={csrf}
          status={spot}
          credits={creditsOf(view, 'spotlight')}
          now={now.toISOString()}
        />
      )}
    </>
  );
}
