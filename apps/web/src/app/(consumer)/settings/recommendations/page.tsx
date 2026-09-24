/**
 * `/settings/recommendations` — the links this account has sent (`PROF-6`,
 * feature map §2 row 22; P87e, over P87d's API; ADR-109).
 *
 * ## Why this screen exists at all
 *
 * A recommendation is **single-use** and does not rotate: minting again makes
 * a second link and leaves the first working (PRD §12 q674), which is right
 * for a message to a particular friend and means an account accumulates them.
 * `DELETE /me/recommendations/:id` is how a sender withdraws one, and without
 * this list it would have no caller — a route nobody can reach is a capability
 * nobody has (P86c).
 *
 * ## No link is shown here, ever
 *
 * The row keeps a SHA-256; the URL was answered once, at the mint. So this
 * screen shows who a link was about and what became of it, and there is
 * nothing on it to copy. A "show me that link again" control is not missing —
 * it is impossible, and saying so is better than a row that looks incomplete.
 *
 * `profiles.display_name` is what names the subject, and registration does not
 * write one (PRD §12 q678), so a perfectly real row can say "someone".
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { SentRecommendations } from '@/components/profile/sent-recommendations';
import { csrfToken } from '@/lib/server/csrf';
import { myRecommendations } from '@/lib/server/recommendations';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('profile.sentRecommendations');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function SentRecommendationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t, signedIn, links, csrf, format] = await Promise.all([
    searchParams,
    getTranslations('profile.sentRecommendations'),
    hasSessionCookie(),
    myRecommendations(),
    csrfToken(),
    getFormatter(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent('/settings/recommendations')}`);
  }

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('title')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/settings">{t('backToSettings')}</Link>
        </Button>
      </div>
      <p className="type-body-sm text-foreground-muted">{t('intro')}</p>

      {query['revoked'] === '1' ? (
        <output
          className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="recommendation-revoked"
        >
          {t('revoked')}
        </output>
      ) : null}

      <SentRecommendations
        csrf={csrf}
        links={links ?? []}
        /*
         * The server's own clock, rendered rather than read from the browser:
         * `recommendationStateOf` compares `expiresAt` to a moment, and two
         * clocks would make a row say "expired" on one device and "sent" on
         * another. Identical hydration, the P62 rule for a countdown.
         */
        now={new Date().getTime()}
        expiryLabels={(links ?? []).map((link) => ({
          id: link.id,
          label: format.dateTime(new Date(link.expiresAt), {
            dateStyle: 'medium',
            timeStyle: 'short',
          }),
        }))}
      />
    </div>
  );
}
