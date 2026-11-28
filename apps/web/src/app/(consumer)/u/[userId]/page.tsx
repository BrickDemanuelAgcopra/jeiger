/**
 * `/u/:userId` — somebody else's profile (`PROF-1`, `PROF-5`, feature map §2).
 *
 * ## Not public, and that is a decision rather than an omission
 *
 * `GET /profiles/:userId` requires authentication (PRD §12 question 51): the
 * profile carries dating answers, and shipping it open is the direction that
 * cannot be taken back. So this route is **not** in `PUBLIC_PREFIXES` and a
 * signed-out visitor is redirected to sign in rather than shown a stub.
 *
 * That is also why there is no `LocalBusiness`-style structured data here and
 * why the metadata is `noindex`: a page a crawler cannot reach should not claim
 * otherwise.
 */

import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge, Button, CompletionMeter, cardVariants, cn } from '@jeiger/ui';

import { GiftIdeas } from '@/components/gifts/gift-ideas';
import { RecommendPanel } from '@/components/profile/recommend-panel';
import { JeigerRating } from '@/components/tournaments/jeiger-rating';
import { csrfToken } from '@/lib/server/csrf';
import { profile } from '@/lib/server/profile';
import { hasSessionCookie } from '@/lib/server/session';
import { tournamentRatingsOf } from '@/lib/server/tournament-ratings';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('profile.public');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function PublicProfilePage({
  params,
}: {
  readonly params: Promise<{ userId: string }>;
}): Promise<React.JSX.Element> {
  const [{ userId }, t, signedIn] = await Promise.all([
    params,
    getTranslations('profile.public'),
    hasSessionCookie(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent(`/u/${userId}`)}`);
  }

  const [view, csrf, ratings] = await Promise.all([
    profile(userId),
    csrfToken(),
    // TASK-248d (q1453): JEIGER's own rating; `null` hides the section.
    tournamentRatingsOf(userId),
  ]);
  // A blocked, deleted, privacy-restricted or non-existent account are all the
  // same 404 from the API, deliberately — telling them apart would confirm the
  // account exists.
  if (view === null) notFound();

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      {/* TASK-117s PR-3: who this is, on the kit's floating glass card. */}
      <div className={cn(cardVariants({ variant: 'glass' }), 'flex flex-col gap-4 p-6')}>
        <h1 className="type-h1">{view.displayName ?? t('noName')}</h1>

        {view.bio === null ? null : <p className="type-body-sm text-foreground">{view.bio}</p>}

        {view.badges.length === 0 ? null : (
          <ul aria-label={t('badges')} className="flex flex-wrap gap-2">
            {view.badges.map((badge) => (
              <li key={badge.badgeKey}>
                {/* The server's own label, not a key this app would have to translate. */}
                <Badge tone="neutral">{badge.label}</Badge>
              </li>
            ))}
          </ul>
        )}

        {/*
        Stats are `profile.visible_stats` on the server and `hideStats` in the
        person's own privacy block, so an empty list here means "not shown"
        rather than "none" — and the page says nothing either way.
      */}
        {view.stats.length === 0 ? null : (
          <dl className="flex flex-wrap gap-x-6 gap-y-1">
            {view.stats.map((stat) => (
              <div key={stat.key} className="flex gap-1.5">
                <dt className="type-caption text-foreground-subtle">{t(`stats.${stat.key}`)}</dt>
                <dd className="type-caption text-foreground">{stat.value}</dd>
              </div>
            ))}
          </dl>
        )}

        <CompletionMeter value={view.completionPct} label={t('completion')} size="sm" />
      </div>

      <JeigerRating ratings={ratings} />

      {/*
        §33's gift suggestions (P84a's route, P84e's surface). Here rather than
        in the gift checkout, because the checkout already knows which product
        is being sent and this answers the question *before* one is chosen.

        Asked for, never read on load: the route calls a model synchronously,
        so a read here would bill a vendor for every visit to somebody's
        profile. The capability behind it is the boolean `gift.send`, so a
        refusal costs nothing and the panel simply says it has no ideas.

        Not on your own profile. `viewerRelation` is echoed by the API for
        exactly this kind of decision, and nobody buys themselves a present.
      */}
      {view.viewerRelation === 'self' ? null : (
        <GiftIdeas
          csrf={csrf}
          recipientUserId={userId}
          recipientName={view.displayName ?? t('noName')}
        />
      )}

      {/*
        Opening a conversation is `POST /conversations`, which needs a body and
        a CSRF token — so it is the messages page's own form rather than a link
        that pretends to be one. `?to=` carries the intent across.
      */}
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="secondary">
          <a href={`/messages?to=${encodeURIComponent(userId)}`}>{t('message')}</a>
        </Button>
      </div>

      {/*
        P87e · `PROF-6` — hand this profile to a friend as a single-use link.
        Offered on your own profile as well as on somebody else's: §2's
        Consumer column is "Share", the sharing switch is the **subject's**
        either way, and sharing yourself is therefore your own switch (PRD §12
        q677). The API decides whether it may be shared at all; a refusal
        arrives worded as `sharing_off`.
      */}
      <RecommendPanel
        csrf={csrf}
        userId={userId}
        displayName={view.displayName ?? t('noName')}
        mine={view.viewerRelation === 'self'}
      />
    </div>
  );
}
