/**
 * `/play/:gameId` — the Rock-Paper-Scissors arena (`RPS-2`; PDD §9, feature
 * map §13; P63 · TASK-063).
 *
 * Also where `jeiger://play/:gameId` and `https://jeiger.com/play/:gameId`
 * land: every live game message carries that Play link
 * (`RPS_PLAY_DEEP_LINK_TEMPLATE`), the push handler routes it, and Expo Router
 * maps the path to this file. So this route has to answer three visitors:
 *
 * - **Signed out.** The link was followed from an email or a push on a phone
 *   with no session. A sentence and a sign-in that comes back here — the login
 *   screen takes a `next` path, checked against the same allow-list as a deep
 *   link, so a link cannot send somebody anywhere but a route of ours.
 * - **Signed in, not a player.** `GET /games/:gameId` answers 404 for a game
 *   the caller is not in, the same as for one that does not exist; the screen
 *   says so in a sentence rather than a not-found route (P53's rule for a page
 *   a link opens).
 * - **A player.** The game, a room token for the first join, and the
 *   presentation — names, title, stake — from reads this viewer already has.
 *
 * `now` is the instant the game was read, so the first countdown is the
 * server's window rather than the phone's clock (P53); the arena ticks from
 * there.
 *
 * TASK-211b · `RPS-5`: once the match is decided (or fell back), the loser is
 * asked who pays — the pop-up shows here as well as on the event screen. A
 * live match asks again when its result sheet closes, which is when the
 * question has had time to exist (the web re-reads its page at that moment).
 */

import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { ArenaPresentation, CosmeticItem, GameView, RpsPaymentView } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { PlayArena } from '@/components/play/PlayArena';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { gameView, roomToken } from '@/lib/api/games';
import { rpsPayment } from '@/lib/api/rps-payment';
import { arenaCatalogue } from '@/lib/api/virtual-goods';
import { gameBaseUrl } from '@/lib/env';
import { presentationFor } from '@/lib/game/presentation';
import { useSession } from '@/lib/session/use-session';

interface Loaded {
  readonly game: GameView;
  readonly presentation: ArenaPresentation;
  readonly token: string | null;
  readonly readAt: number;
  /** P102c: the catalogue the room's SKUs are drawn with; `null` without one. */
  readonly catalogue: readonly CosmeticItem[] | null;
  readonly emoteIds: readonly string[] | null;
}

export default function PlayScreen() {
  const theme = useTheme();
  const { gameId } = useLocalSearchParams<{ gameId: string }>();
  const session = useSession();

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [payment, setPayment] = useState<RpsPaymentView | null>(null);

  const read = useCallback(async (): Promise<void> => {
    if (gameId === undefined || session.status !== 'signed-in') return;
    try {
      const game = await gameView(gameId);
      if (game === null) {
        setMissing(true);
        setFailure(null);
        return;
      }
      const decided = game.state === 'Finished' || game.state === 'Fallback';
      const [token, presentation, economy, question] = await Promise.all([
        roomToken(gameId).catch(() => null),
        presentationFor(game),
        // Never fails the screen: without it the arena draws the defaults.
        arenaCatalogue(),
        // Nor does who pays: the event screen asks it too.
        decided ? rpsPayment(game.eventId).catch(() => null) : Promise.resolve(null),
      ]);
      setPayment(question);
      setLoaded({
        game,
        presentation,
        token: token?.token ?? null,
        readAt: Date.now(),
        catalogue: economy?.catalogue ?? null,
        emoteIds: economy?.cosmetics.emotes ?? null,
      });
      setMissing(false);
      setFailure(null);
    } catch (caught) {
      setFailure(describeError(caught));
    }
  }, [gameId, session.status]);

  // Only the game: called while the room is unreachable, so a window that
  // opened or closed meanwhile is drawn. Names and stake do not change.
  const refreshGame = useCallback((): void => {
    if (gameId === undefined) return;
    void (async () => {
      try {
        const game = await gameView(gameId);
        if (game === null) return;
        setLoaded((current) =>
          current === null ? current : { ...current, game, readAt: Date.now() },
        );
      } catch {
        // The next tick tries again; the arena keeps drawing what it has.
      }
    })();
  }, [gameId]);

  const eventId = loaded?.game.eventId;
  const readPayment = useCallback((): void => {
    if (eventId === undefined) return;
    void (async () => {
      try {
        setPayment(await rpsPayment(eventId));
      } catch {
        // Keeps what it has; the event screen asks the same question.
      }
    })();
  }, [eventId]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (session.status === 'loading') {
    return (
      <Screen testID="play-screen">
        <ScreenHeader title="Play" />
        <Loading />
      </Screen>
    );
  }

  if (session.status === 'signed-out') {
    return (
      <Screen insetBottom testID="play-signed-out">
        <ScreenHeader title="Play" />
        <EmptyState
          icon="gamepad-2"
          title="Sign in to play"
          message="This match is between two JEIGER accounts. Sign in and you will come straight back here."
          action={
            <Button
              onPress={() =>
                router.replace({
                  pathname: '/(auth)/login',
                  params: { next: `/play/${encodeURIComponent(gameId ?? '')}` },
                })
              }
              testID="play-sign-in"
            >
              Sign in to play
            </Button>
          }
        />
      </Screen>
    );
  }

  if (failure !== null) {
    return (
      <Screen testID="play-screen">
        <ScreenHeader title="Play" />
        <ErrorState message={failure} onRetry={() => void read()} />
      </Screen>
    );
  }

  if (missing) {
    return (
      <Screen insetBottom testID="play-not-found">
        <ScreenHeader title="Play" />
        <EmptyState
          icon="gamepad-2"
          title="This match isn’t yours"
          message="Only the two players can open a game. If you were sent a challenge, open it from the message you received."
          action={
            <Button variant="secondary" onPress={() => router.replace('/(tabs)')}>
              Back to JEIGER
            </Button>
          }
        />
      </Screen>
    );
  }

  if (loaded === null) {
    return (
      <Screen testID="play-screen">
        <ScreenHeader title="Play" />
        <Loading />
      </Screen>
    );
  }

  return (
    <Screen insetBottom testID="play-screen">
      <ScreenHeader title="Play" subtitle={loaded.presentation.eventTitle} />
      <View style={{ flex: 1, paddingHorizontal: theme.space[2] }}>
        <PlayArena
          key={loaded.game.id}
          game={loaded.game}
          presentation={loaded.presentation}
          roomToken={loaded.token}
          colyseusUrl={gameBaseUrl()}
          now={loaded.readAt}
          onRefresh={refreshGame}
          catalogue={loaded.catalogue}
          emoteIds={loaded.emoteIds}
          onMatchSheetClosed={readPayment}
          payment={payment}
          onPaymentChanged={(next) => (next === null ? readPayment() : setPayment(next))}
        />
      </View>
    </Screen>
  );
}
