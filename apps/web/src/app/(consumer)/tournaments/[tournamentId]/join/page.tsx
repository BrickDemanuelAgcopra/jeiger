/**
 * `/tournaments/:id/join?t=<token>` — an emailed doubles invitation (TASK-244i ·
 * `TRN-4`, PRD §12 q1366; the TASK-053 rules for a page opened by a mailed
 * single-use link).
 *
 * Public (`routes.ts`): the person who follows the link may have no account
 * yet. Signed out, the page names the tournament and asks for a sign-in that
 * comes back here with the link unspent (reading never spends it). Signed in, it
 * offers Accept, which claims the invitation through
 * `POST /tournaments/:id/invitations/claim` — the token in the form body — and
 * lands on the tournament page. A missing or malformed token is a sentence,
 * never a 404; the API says whether a well-formed one is lapsed or spent.
 * `noindex` and `referrer: no-referrer`, because the URL carries the token.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { JoinInvitationForm } from '@/components/tournaments/join-invitation';
import { glassPanel } from '@/lib/glass';
import { inviteTokenOf, tournamentHref, tournamentJoinHref } from '@/lib/tournament-view';
import { csrfToken } from '@/lib/server/csrf';
import { hasSessionCookie } from '@/lib/server/session';
import { publicTournament } from '@/lib/server/tournaments';

interface PageProps {
  readonly params: Promise<{ tournamentId: string }>;
  readonly searchParams: Promise<{ t?: string | string[] }>;
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tournaments.join');
  return {
    title: t('heading'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function JoinTournamentPage({
  params,
  searchParams,
}: PageProps): Promise<React.JSX.Element> {
  const [{ tournamentId }, query] = await Promise.all([params, searchParams]);
  const token = inviteTokenOf(query.t);
  const [t, signedIn, csrf, tournament] = await Promise.all([
    getTranslations('tournaments.join'),
    hasSessionCookie(),
    csrfToken(),
    publicTournament(tournamentId).catch(() => null),
  ]);
  const back = `${tournamentJoinHref(tournamentId)}?t=${encodeURIComponent(token ?? '')}`;

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
      <section
        aria-labelledby="join-heading"
        className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
        data-testid="tournament-join-page"
      >
        <h1 id="join-heading" className="type-h1 text-pretty">
          {t('heading')}
        </h1>
        {tournament === null ? (
          <p className="text-sm text-foreground-muted">{t('unreadable')}</p>
        ) : (
          <p className="text-sm">
            {t('intro', { title: tournament.title })}{' '}
            <Link
              href={tournamentHref(tournament.id) as Route}
              className="underline underline-offset-4"
            >
              {t('viewTournament')}
            </Link>
          </p>
        )}
        {token === undefined ? (
          <p className="text-sm" data-testid="tournament-join-broken">
            {t('broken')}
          </p>
        ) : signedIn ? (
          <JoinInvitationForm csrf={csrf} tournamentId={tournamentId} token={token} />
        ) : (
          <div className="flex flex-col gap-2 text-sm">
            <p>{t('signInFirst')}</p>
            <p>
              <Link
                href={`/login?next=${encodeURIComponent(back)}` as Route}
                className="underline underline-offset-4"
              >
                {t('signIn')}
              </Link>{' '}
              ·{' '}
              <Link
                href={`/register?next=${encodeURIComponent(back)}` as Route}
                className="underline underline-offset-4"
              >
                {t('register')}
              </Link>
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
