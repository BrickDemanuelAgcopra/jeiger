/**
 * `/play/:gameId` — the Rock-Paper-Scissors arena (PDD §9, feature map §13).
 *
 * ## A placeholder, like `/i/:eventId`
 *
 * The arena is P56's: a Colyseus client, a room JWT, the commit-reveal round
 * trip and an R3F scene with a 2D fallback chosen by `rps.render_mode`. None of
 * that can be stubbed usefully, and none of it should be — the room is a view
 * of server state and a client that guessed at it would be a client that could
 * be wrong about who won.
 *
 * The route exists because the **Play deep link** does: P57 sends
 * `https://jeiger.app/play/{gameId}` in `rps.challenge`, `rps.cycle_opened` and
 * the countdown reminders, and this task adds `/play/*` to the universal-link
 * claim list — which P28 omitted while claiming `/games/*`, a path nothing
 * sends.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('play');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function PlayPage({
  params,
}: {
  readonly params: Promise<{ gameId: string }>;
}): Promise<React.JSX.Element> {
  const [{ gameId }, t] = await Promise.all([params, getTranslations('play')]);

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <h1 className="type-h1">{t('heading')}</h1>
      <p className="type-body-sm text-foreground-muted">{t('comingSoon')}</p>
      <p className="type-caption text-foreground-subtle">{t('reference', { id: gameId })}</p>
      <Button asChild variant="secondary" className="self-start">
        <Link href="/">{t('backToFeed')}</Link>
      </Button>
    </div>
  );
}
