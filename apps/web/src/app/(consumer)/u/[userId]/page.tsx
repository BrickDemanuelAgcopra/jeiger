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
import { Button, CompletionMeter } from '@jeiger/ui';

import { profile } from '@/lib/server/profile';
import { hasSessionCookie } from '@/lib/server/session';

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

  const view = await profile(userId);
  // A blocked, deleted, privacy-restricted or non-existent account are all the
  // same 404 from the API, deliberately — telling them apart would confirm the
  // account exists.
  if (view === null) notFound();

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <h1 className="type-h1">{view.displayName ?? t('noName')}</h1>

      {view.bio === null ? null : <p className="type-body-sm text-foreground">{view.bio}</p>}

      {view.badges.length === 0 ? null : (
        <ul aria-label={t('badges')} className="flex flex-wrap gap-2">
          {view.badges.map((badge) => (
            <li
              key={badge.badgeKey}
              className="rounded-full border border-border px-2 py-0.5 type-caption text-foreground-muted"
            >
              {/* The server's own label, not a key this app would have to translate. */}
              {badge.label}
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
    </div>
  );
}
