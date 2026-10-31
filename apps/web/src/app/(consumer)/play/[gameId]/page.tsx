/**
 * `/play/:gameId` — the Rock-Paper-Scissors arena (`RPS-2`; PDD §9, feature
 * map §13; P62 · TASK-062).
 *
 * The **Play** deep link every live game message carries lands here
 * (`RPS_PLAY_DEEP_LINK_TEMPLATE`). The route is public so that it can answer a
 * visitor who followed that link from an email without a session: they get a
 * sentence and a sign-in that comes back here. A signed-in visitor who is not
 * one of the two players gets the API's 404 as a sentence, never `notFound()`
 * (P53's rule for a page a link opens).
 *
 * ## What this page reads, and what it hands the client
 *
 * The game itself is P58's `GET /games/:gameId`, parsed with the contracts
 * schema, and the room JWT for the first join comes from the same module. The
 * two names, the title and the stake are **presentation**, composed from what
 * this viewer may already read: the organizer sees their event, its cost
 * share and its participant list; the invitee sees their invitation, which
 * names the organizer. Neither read tells the client anything it decides by.
 *
 * The viewer's economy read (`GET /me/virtual-goods`, P102c) is the
 * catalogue the arena resolves each seat's equipped SKUs against, and the
 * emotes this viewer may send. It never fails the page: without it the arena
 * draws the defaults, which is what the room shows for such a seat anyway.
 *
 * `now` is the server's clock, so the first countdown paints identically on
 * both sides (P53); the client ticks from there.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';
import type { GameView, RpsPlayer, RpsViewState } from '@jeiger/contracts';

import { PlayArena } from '@/components/play/play-arena';
import { RpsPaymentDialog } from '@/components/play/rps-payment-dialog';
import { isGameUnavailable } from '@/lib/server/game-read';
import type { ArenaPresentation } from '@/lib/game/view-state';
import { publicEnv } from '@/lib/server/env';
import { csrfToken } from '@/lib/server/csrf';
import { eventCostShare, eventParticipants, eventRpsPayment, eventView } from '@/lib/server/events';
import { gameView, roomToken } from '@/lib/server/games';
import { myInvitation } from '@/lib/server/invitations';
import { myProfile } from '@/lib/server/profile';
import { hasSessionCookie } from '@/lib/server/session';
import { arenaCatalogue } from '@/lib/server/virtual-goods';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('play');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

const playHref = (gameId: string): string => `/play/${encodeURIComponent(gameId)}`;

export default async function PlayPage({
  params,
}: {
  readonly params: Promise<{ gameId: string }>;
}): Promise<React.JSX.Element> {
  const [{ gameId }, t, signedIn] = await Promise.all([
    params,
    getTranslations('play'),
    hasSessionCookie(),
  ]);

  if (!signedIn) {
    return (
      <div className="flex max-w-xl flex-col gap-4" data-testid="play-signed-out">
        <h1 className="type-h1">{t('heading')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('signedOut')}</p>
        <Button asChild className="self-start">
          <Link href={`/login?next=${encodeURIComponent(playHref(gameId))}`}>{t('signIn')}</Link>
        </Button>
      </div>
    );
  }

  /*
   * TASK-156: a game read the API refuses for load (429) or cannot answer
   * (5xx, unreachable) is a sentence and a retry, not the error boundary. The
   * game is decided on the server either way; this page is only its view.
   */
  let game: GameView | null;
  try {
    game = await gameView(gameId);
  } catch (error) {
    if (!isGameUnavailable(error)) throw error;
    return (
      <div className="flex max-w-xl flex-col gap-4" data-testid="play-unavailable">
        <h1 className="type-h1">{t('heading')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('unavailable')}</p>
        <Button asChild variant="secondary" className="self-start">
          <Link href={playHref(gameId)}>{t('tryAgain')}</Link>
        </Button>
      </div>
    );
  }
  if (game === null) {
    return (
      <div className="flex max-w-xl flex-col gap-4" data-testid="play-not-found">
        <h1 className="type-h1">{t('heading')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('notYours')}</p>
        <Button asChild variant="secondary" className="self-start">
          <Link href="/">{t('backToFeed')}</Link>
        </Button>
      </div>
    );
  }

  /*
   * TASK-211 · `RPS-5`: once the match is decided (or fell back), the loser
   * is asked who pays — the pop-up shows here as well as on the event page.
   */
  const decided = game.state === 'Finished' || game.state === 'Fallback';
  const [token, presentation, economy, payment, csrf] = await Promise.all([
    // No token is not fatal: the arena asks for its own when it joins.
    roomToken(gameId).catch(() => null),
    presentationFor(game, t('you'), t('untitledEvent'), t('opponent')),
    arenaCatalogue(),
    decided ? eventRpsPayment(game.eventId).catch(() => null) : Promise.resolve(null),
    decided ? csrfToken() : Promise.resolve(''),
  ]);
  // Only what the scene draws by crosses to the client: SKU, kind, name, assets.
  const catalogue =
    economy?.catalogue.map(({ sku, kind, name, assets }) => ({ sku, kind, name, assets })) ?? null;
  // The server's clock, so the first countdown hydrates identically (P53).
  const now = new Date().getTime();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-baseline justify-between gap-3">
        <h1 className="type-h1">{t('heading')}</h1>
        <p className="type-caption text-foreground-subtle" data-testid="play-event-title">
          {presentation.eventTitle}
        </p>
      </div>
      <PlayArena
        game={game}
        presentation={presentation}
        roomToken={token?.token ?? null}
        colyseusUrl={publicEnv().colyseusUrl}
        now={now}
        catalogue={catalogue}
        emoteIds={economy?.cosmetics.emotes ?? null}
        payment={
          payment === null ? null : (
            <RpsPaymentDialog
              view={payment}
              csrf={csrf}
              idempotencyKey={`rps-payment:${game.eventId}:${crypto.randomUUID()}`}
              returnTo={playHref(gameId)}
            />
          )
        }
      />
    </div>
  );
}

/**
 * The two names, the title and the stake, from what this viewer may read.
 *
 * Every read here is one that already exists for its own page; a failure in
 * any of them leaves a placeholder name rather than a broken arena, because
 * none of it is something the game decides by. Each read catches its own
 * failure (TASK-156): before, they rethrew anything but 401/403/404, and a
 * throttled reload landed on the error page.
 */
async function presentationFor(
  game: GameView,
  youLabel: string,
  untitled: string,
  opponentLabel: string,
): Promise<ArenaPresentation> {
  const profile = await myProfile().catch(() => null);
  const me: RpsPlayer = { name: profile?.displayName?.trim() || youLabel };

  if (game.seat === 'challenger') {
    const [event, costShare, participants] = await Promise.all([
      eventView(game.eventId).catch(() => null),
      eventCostShare(game.eventId).catch(() => null),
      eventParticipants(game.eventId).catch(() => []),
    ]);
    const invitee =
      participants.find((p) => p.userId !== null && p.status === 'Accepted') ??
      participants.find((p) => p.userId !== null) ??
      participants[0];
    return {
      seat: game.seat,
      me,
      opponent: { name: invitee?.name.trim() || opponentLabel },
      eventTitle: event?.title?.trim() || untitled,
      ...stakeOf(costShare?.estimate),
    };
  }

  const invitation = await myInvitation(game.eventId).catch(() => null);
  return {
    seat: game.seat,
    me,
    opponent: { name: invitation?.organizerName.trim() || opponentLabel },
    eventTitle: invitation?.title?.trim() || untitled,
    ...stakeOf(invitation?.estimate),
  };
}

function stakeOf(
  estimate: { readonly effectiveMinor: number; readonly currency: string } | undefined,
): { stake?: RpsViewState['stake'] } {
  if (estimate === undefined || estimate.effectiveMinor <= 0) return {};
  return { stake: { amount: estimate.effectiveMinor, currency: estimate.currency } };
}
