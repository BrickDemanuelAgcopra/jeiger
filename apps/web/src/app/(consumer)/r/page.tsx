/**
 * `/r?t=` — a recommendation link (`PROF-6`, feature map §2 row 22; P87e, over
 * P87d's API; ADR-109).
 *
 * ## The one link on this platform that is read *with* a session
 *
 * Every other bearer link here — an invitation, a gift code, a pay link, a
 * survey, a Share Date — is answered by somebody who may have no account, and
 * each of those pages is in `PUBLIC_PREFIXES` for exactly that reason. This
 * one is not, and that is a decision rather than an omission: a recommendation
 * names a **profile**, and a profile is signed-in only on purpose (PRD §12
 * q51). Both API routes are authenticated, so a signed-out visitor is carried
 * to sign in by the proxy and comes straight back, with the link still unspent
 * — because reading never spends it.
 *
 * That is also what makes the link honestly "app-only", which is §2's word:
 * this page has nothing to draw but two display names and a way in.
 *
 * ## Reading never spends it; the answer does
 *
 * So a preview fetcher, a double tap and a backgrounded tab all leave the link
 * working, and only pressing the button burns it. Each of the three ends is a
 * **sentence** rather than a `notFound()` (the P53 rule for a page opened from
 * a message), and the page is `noindex` with `referrer: no-referrer` so the
 * token in the address bar reaches neither a search engine nor another site's
 * logs.
 *
 * ## A fresh account has no display name
 *
 * `PROFILE_NAMES` reads `profiles.display_name`, which registration does not
 * write (PRD §12 q678), so both names can be `null` for a perfectly real pair
 * of people. The page says "someone" rather than rendering a gap.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';

import { AcceptRecommendation } from '@/components/profile/accept-recommendation';
import { RECOMMENDATION_LANDING_PATH } from '@/lib/recommendation-view';
import { csrfToken } from '@/lib/server/csrf';
import { recommendationByLink } from '@/lib/server/recommendations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('profile.recommendation');
  return {
    title: t('heading'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function RecommendationPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t] = await Promise.all([searchParams, getTranslations('profile.recommendation')]);
  const token = typeof query['t'] === 'string' ? query['t'] : undefined;
  const [found, csrf] = await Promise.all([recommendationByLink(token), csrfToken()]);

  if (found.kind === 'signed_out') {
    /*
     * The proxy sends a signed-out visitor to sign in before this renders, so
     * what lands here is an expired or revoked session — the remedy is to sign
     * in again, and the link is untouched because reading never spends it.
     */
    const next =
      token === undefined
        ? RECOMMENDATION_LANDING_PATH
        : `${RECOMMENDATION_LANDING_PATH}?t=${encodeURIComponent(token)}`;
    return (
      <div className="flex max-w-md flex-col gap-3">
        <h1 className="type-h1">{t('heading')}</h1>
        <p className="type-body-sm text-foreground-muted" data-testid="recommendation-signed_out">
          {t('ends.signed_out')}
        </p>
        <Link
          href={`/login?next=${encodeURIComponent(next)}` as Route}
          className="type-body-sm text-link underline underline-offset-2"
        >
          {t('signIn')}
        </Link>
      </div>
    );
  }

  if (found.kind !== 'ok') {
    return (
      <div className="flex max-w-md flex-col gap-3">
        <h1 className="type-h1">{t('heading')}</h1>
        <p
          className="type-body-sm text-foreground-muted"
          data-testid={`recommendation-${found.kind}`}
        >
          {t(`ends.${found.kind}`)}
        </p>
      </div>
    );
  }

  const from = found.view.recommendedBy ?? t('someone');
  const about = found.view.subjectDisplayName ?? t('someone');

  return (
    <div className="flex max-w-md flex-col gap-4" data-testid="recommendation-page">
      <h1 className="type-h1">{t('heading')}</h1>
      <p className="type-body">{t('body', { from, about })}</p>
      <p className="type-body-sm text-foreground-muted">
        {found.view.acceptedByYou ? t('already') : t('single')}
      </p>
      {/*
        The token goes back in the **form body**, never read off the URL a
        second time: CSRF plus same-origin is what authorises the write on top
        of the session the API already requires (P53's arrangement).
      */}
      <AcceptRecommendation csrf={csrf} token={token ?? ''} name={about} />
    </div>
  );
}
