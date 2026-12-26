/**
 * The Play screen's live half (`RPS-2`, `RPS-3`, `RPS-5`, `RPS-6`;
 * P63 · TASK-063 — the phone twin of `apps/web`'s `play-arena.tsx`).
 *
 * Everything the design layer refused to own lives here: the socket
 * (`useRpsRoom`), the clock, the crypto (`commitment.ts`), the sealed pick
 * (`nonce-store.ts`), the haptics and sounds (`feedback.ts`), and the choice
 * between the 3D scene and the 2D arena. What it hands the design layer is one
 * `RpsViewState`, projected by the contracts' `toViewState` from the room's
 * snapshot, and what it takes back is `RpsClientMessage` — nothing else
 * crosses.
 *
 * ## A move is API first, room second
 *
 * `compose` does the network call: it seals the pick, posts the hash to
 * `POST /games/:id/commit`, and only then returns the message — so a refusal
 * (a closed window, a second commit) surfaces in the panel's alert instead of
 * being swallowed, and the pick is forgotten again. `onMessage` then nudges
 * the room, which re-reads the API and shows both players the change (ADR-067
 * §1). The room never sees the pick or the nonce.
 *
 * ## Reveal on request
 *
 * PDD §9.2: "when both commits … the room requests reveals". The request is
 * the room's phase flipping to `reveal`; this component answers it once per
 * cycle on its own if this device holds the seal, and leaves the Reveal button
 * as the hand-driven path if that answer is refused. An unrevealed commit is
 * no pick when the window closes.
 *
 * ## Which arena
 *
 * `rules.renderMode` (`rps.render_mode`) says what the platform wants; the
 * device may still say no. `chooseRenderMode` in the contracts draws 2D when
 * the rule says so, when the viewer asked the OS for reduced motion (WCAG
 * 2.3.3 — a scene that idles and tweens is motion), when the arena could
 * not be drawn, or when the viewer chose it (a remembered preference, not a
 * rule). PRD §12 q353.
 */

import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import {
  chooseRenderMode,
  CommitAcceptedSchema,
  DEFAULT_ARENA_SKIN_ID,
  cycleResultFor,
  poseFor,
  RevealAcceptedSchema,
  RpsRoomEmoteRelaySchema,
  RpsRoomMatchDecidedSchema,
  RpsRoomResolvedCycleSchema,
  toResolution,
  toViewState,
  type ArenaPresentation,
  type CosmeticItem,
  type GameView,
  type RpsClientMessage,
  type RpsPaymentView,
  type RpsRoomMatchDecided,
  type RpsRoomResolvedCycle,
  type RpsViewState,
} from '@jeiger/contracts';
import {
  Button,
  Icon,
  IconButton,
  RpsArena2D,
  RpsFallbackNotice,
  RpsHud,
  RpsResultSheet,
  RpsVictoryBurst,
  useReducedMotion,
  useTheme,
  type RpsIntent,
  type RpsMessageComposer,
} from '@jeiger/ui-native';

import { ROUND_HOLD_MS } from '@/components/play/FaceOff';
import { RpsArena3D } from '@/components/play/RpsArena3D';
import { RpsPaymentSheet } from '@/components/play/RpsPaymentSheet';
import { useRpsRoom, type UseRpsRoomOptions } from '@/components/play/use-rps-room';
import { useToldScores } from '@/components/play/use-told-scores';
import { describeError } from '@/lib/api/describe';
import { commitPick, revealPick, roomToken } from '@/lib/api/games';
import { commitHash, newNonce } from '@/lib/game/commitment';
import { createFeedback, mutedPreference, type Feedback, type SoundCue } from '@/lib/game/feedback';
import {
  forgetSealed,
  recallSealed,
  rememberSealed,
  restoreSealed,
  type SealedPick,
} from '@/lib/game/nonce-store';
import { definePreference } from '@/lib/game/preferences';
import { arenaCosmeticsOf, arenaScene } from '@/lib/game/cosmetics';

export interface PlayArenaProps {
  readonly game: GameView;
  readonly presentation: ArenaPresentation;
  readonly roomToken: string | null;
  /** `EXPO_PUBLIC_COLYSEUS_URL`. */
  readonly colyseusUrl: string;
  /** The instant the screen read the game, so the first countdown is the server's. */
  readonly now: number;
  /** Re-read `GET /games/:gameId` — called while the room is unreachable. */
  readonly onRefresh: () => void;
  /**
   * The viewer's catalogue (`GET /me/virtual-goods`, P102c): the items the
   * room's SKUs are drawn with, and the emote ids this viewer may send.
   * `null` without a read — the defaults.
   */
  readonly catalogue?: readonly CosmeticItem[] | null;
  readonly emoteIds?: readonly string[] | null;
  /**
   * TASK-211b · `RPS-5`: where this viewer stands on who pays once the match is
   * decided (`GET /events/:id/rps/payment`); the arena draws the pop-up
   * (`RpsPaymentSheet`) and keeps it shut while the result sheet is up, so two
   * modals never stack — the web arena's `payment` slot. `null` draws nothing.
   */
  readonly payment?: RpsPaymentView | null;
  /** An answer moved it on (`null`: re-read it). */
  readonly onPaymentChanged?: (next: RpsPaymentView | null) => void;
  /** The match's result sheet closed: a live match's question may be waiting now. */
  readonly onMatchSheetClosed?: () => void;
  /** Test seams; the screen passes nothing. */
  readonly createClient?: UseRpsRoomOptions['createClient'];
  readonly retryDelaysMs?: UseRpsRoomOptions['retryDelaysMs'];
  readonly feedback?: Feedback;
  readonly testID?: string;
}

/** "Show me the 2D view" — a viewer preference, never a rule (PRD §12 q353). */
export const prefer2dPreference = definePreference('rps_prefer_2d');
const EMOTE_MS = 2_500;
/** How often to re-read the API while the room is unreachable. */
const REFRESH_MS = 15_000;

const COPY = {
  connection: {
    connecting: 'Joining the room…',
    reconnecting: 'Reconnecting…',
    unavailable: 'The room is unreachable. Your pick still counts — the window is the server’s.',
  },
  errors: {
    commitRefused: 'The room did not accept that pick.',
    revealRefused: 'The room did not accept that reveal.',
    noSeal: 'This phone did not seal that pick, so it cannot reveal it.',
  },
  hud: {
    mute: 'Mute sounds',
    unmute: 'Unmute sounds',
    show2d: '2D view',
    show3d: '3D view',
    event: 'Event',
  },
  sheet: { nextCycle: 'Next cycle', openEvent: 'Open the event' },
} as const;

/** The one sentence a screen reader gets in place of the scene. */
export function describeScene(view: RpsViewState): string {
  const score = `You ${String(view.scores.me)}, ${view.opponent.name} ${String(view.scores.opponent)}.`;
  switch (view.phase) {
    case 'waiting':
      return `Waiting for ${view.opponent.name} to join the room. ${score}`;
    case 'commit':
      return `Cycle ${String(view.cycleNo)}: pick your signal. ${score}`;
    case 'reveal':
      return `Cycle ${String(view.cycleNo)}: both seals are in. ${score}`;
    case 'cycle_result':
      return `Cycle ${String(view.cycleNo)} resolved. ${score}`;
    case 'match_result':
      return `Match over. ${score}`;
    default:
      return `The game is not running. ${score}`;
  }
}

export function PlayArena({
  game,
  presentation,
  roomToken: initialToken,
  colyseusUrl,
  now: readAt,
  onRefresh,
  catalogue = null,
  emoteIds = null,
  payment = null,
  onPaymentChanged,
  onMatchSheetClosed,
  createClient,
  retryDelaysMs,
  feedback,
  testID = 'play-arena',
}: PlayArenaProps) {
  const theme = useTheme();
  const gameId = game.id;
  const { seat } = presentation;
  const cosmetics = useMemo(() => arenaCosmeticsOf(catalogue, emoteIds), [catalogue, emoteIds]);
  const { lookup } = cosmetics;

  /* ------------------------------------------------------------ the clock */
  const [now, setNow] = useState(readAt);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  /* --------------------------------------------------------- the feedback */
  const cues = useRef<Feedback | null>(feedback ?? null);
  const muted = mutedPreference.use();
  const play = useCallback((cue: SoundCue) => {
    cues.current ??= createFeedback();
    cues.current.cue(cue);
  }, []);
  useEffect(() => {
    const owned = feedback === undefined;
    return () => {
      if (owned) cues.current?.dispose();
    };
  }, [feedback]);

  /* ---------------------------------------------------------- the messages */
  const [announced, setAnnounced] = useState<RpsRoomResolvedCycle | null>(null);
  const [decided, setDecided] = useState<RpsRoomMatchDecided | null>(null);
  // A screen opened after the match is decided shows the result at once; a
  // live screen opens the sheet when the room announces the decision.
  const [sheetOpen, setSheetOpen] = useState(game.outcome !== undefined);
  /*
   * TASK-302: in the 3D arena the two signs fight before anybody wins, so the
   * sheet and its cue wait the round out instead of giving it away. The 2D
   * arena, which is also reduced motion's, tells it at once. `sheetHold` is set
   * below, once the arena is chosen; the room's handler reads it via the ref.
   */
  const sheetHold = useRef(0);
  const sheetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [sheetPending, setSheetPending] = useState(false);
  const openSheet = useCallback(
    (cue: SoundCue): void => {
      clearTimeout(sheetTimer.current);
      const open = (): void => {
        setSheetPending(false);
        setSheetOpen(true);
        play(cue);
      };
      if (sheetHold.current === 0) {
        open();
        return;
      }
      setSheetPending(true);
      sheetTimer.current = setTimeout(open, sheetHold.current);
    },
    [play],
  );
  useEffect(() => () => clearTimeout(sheetTimer.current), []);
  const [emoteShown, setEmoteShown] = useState<{ id: string; at: number } | null>(null);

  const onRoomMessage = useCallback(
    (type: string, payload: unknown): void => {
      switch (type) {
        case 'cycle_resolved': {
          const cycle = RpsRoomResolvedCycleSchema.safeParse(payload);
          if (!cycle.success) return;
          setAnnounced(cycle.data);
          const mine = cycleResultFor(seat, {
            cycleNo: cycle.data.cycleNo,
            challengerPick: cycle.data.challengerPick,
            challengeePick: cycle.data.challengeePick,
            resolution: toResolution(cycle.data),
          });
          openSheet(mine.outcome === 'win' ? 'win' : mine.outcome === 'loss' ? 'loss' : 'draw');
          return;
        }
        case 'match_decided': {
          const match = RpsRoomMatchDecidedSchema.safeParse(payload);
          if (!match.success) return;
          setAnnounced(null);
          setDecided(match.data);
          openSheet(match.data.winner === seat ? 'win' : 'loss');
          return;
        }
        case 'emote': {
          const relay = RpsRoomEmoteRelaySchema.safeParse(payload);
          if (
            !relay.success ||
            relay.data.seat === seat ||
            lookup.emote(relay.data.emote) === undefined
          ) {
            return;
          }
          setEmoteShown({ id: relay.data.emote, at: Date.now() });
          play('emote');
          return;
        }
        default:
        // `cancelled` and `fallback` arrive with the state that says so.
      }
    },
    [seat, play, lookup, openSheet],
  );

  useEffect(() => {
    if (emoteShown === null) return;
    const timer = setTimeout(() => setEmoteShown(null), EMOTE_MS);
    return () => clearTimeout(timer);
  }, [emoteShown]);

  /* -------------------------------------------------------------- the room */
  const refreshToken = useCallback(async (): Promise<string | null> => {
    try {
      return (await roomToken(gameId))?.token ?? null;
    } catch {
      return null;
    }
  }, [gameId]);

  const room = useRpsRoom({
    gameId,
    url: colyseusUrl,
    initialToken,
    refreshToken,
    onMessage: onRoomMessage,
    createClient,
    retryDelaysMs,
  });

  // While the room is unreachable the screen still has the API: re-read it so
  // a window that opened or closed meanwhile is drawn (the room moves nothing).
  useEffect(() => {
    if (room.status === 'connected') return;
    const timer = setInterval(onRefresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [room.status, onRefresh]);

  /* --------------------------------------------------------- which arena */
  const reducedMotion = useReducedMotion();
  const [glUnavailable, setGlUnavailable] = useState(false);
  const prefer2d = prefer2dPreference.use();
  const { mode: renderMode, canDraw3d } = chooseRenderMode({
    rule: game.rules.renderMode,
    reducedMotion,
    glUnavailable,
    prefer2d,
  });
  const onUnavailable = useCallback(() => setGlUnavailable(true), []);
  useEffect(() => {
    sheetHold.current = renderMode === '3d' ? ROUND_HOLD_MS : 0;
  }, [renderMode]);

  /* --------------------------------------------------------- the seal */
  const cycleNo = room.snapshot?.cycleNo ?? game.currentCycle?.cycleNo ?? 0;
  // What this device holds for the open cycle: memory first (synchronous, so a
  // commit is drawn on the same render), then the keychain after a cold start
  // inside the window. `restored` is keyed by cycle so an old answer never
  // stands in for a new window.
  const [restored, setRestored] = useState<{ cycleNo: number; sealed: SealedPick } | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      const sealed = await restoreSealed(gameId, cycleNo);
      if (live && sealed !== undefined) setRestored({ cycleNo, sealed });
    })();
    return () => {
      live = false;
    };
  }, [gameId, cycleNo]);
  const held: SealedPick | null =
    recallSealed(gameId, cycleNo) ??
    (restored !== null && restored.cycleNo === cycleNo ? restored.sealed : null);
  const localPick = held?.pick ?? null;

  /* --------------------------------------------------------- the view */
  // An arena, glow or badge the catalogue does not know draws as the default (P102c).
  const view = useMemo(
    () =>
      toViewState({
        game,
        snapshot: room.snapshot,
        presentation,
        renderMode,
        announced,
        decided,
        localPick,
        arenaSkinOf: (reported) => lookup.arena(reported)?.sku ?? DEFAULT_ARENA_SKIN_ID,
        glowOf: (reported) => (lookup.glow(reported) === undefined ? null : reported),
        badgeOf: (reported) => lookup.badge(reported),
      }),
    [game, room.snapshot, presentation, renderMode, announced, decided, localPick, lookup],
  );

  const cycleSeconds = useMemo(() => {
    const opens = room.snapshot?.opensAt ?? game.currentCycle?.opensAt ?? null;
    const closes = room.snapshot?.closesAt ?? game.currentCycle?.closesAt ?? null;
    if (opens === null || closes === null) return 0;
    return Math.max(1, Math.round((Date.parse(closes) - Date.parse(opens)) / 1000));
  }, [room.snapshot, game.currentCycle]);

  const pose = useMemo(
    () => poseFor(view, cycleSeconds, now, localPick),
    [view, cycleSeconds, now, localPick],
  );
  const scene = useMemo(() => arenaScene(lookup, view.skins), [lookup, view.skins]);
  // What is on screen never runs ahead of the fight (PRD §12 q1502).
  const told = useToldScores(view, renderMode === '3d');
  const shown = useMemo(() => ({ ...view, scores: told.scores }), [view, told.scores]);

  /* --------------------------------------------------------- the moves */
  const compose: RpsMessageComposer = useCallback(
    async (intent: RpsIntent): Promise<RpsClientMessage> => {
      switch (intent.kind) {
        case 'commit': {
          const nonce = newNonce();
          const hash = await commitHash(intent.pick, nonce);
          const sealed: SealedPick = { pick: intent.pick, nonce };
          await rememberSealed(gameId, cycleNo, sealed);
          setRestored({ cycleNo, sealed });
          try {
            CommitAcceptedSchema.parse(await commitPick(gameId, hash));
          } catch (error) {
            forgetSealed(gameId, cycleNo);
            setRestored(null);
            throw new Error(describeError(error) || COPY.errors.commitRefused, { cause: error });
          }
          return { type: 'commit', hash };
        }
        case 'reveal': {
          const sealed =
            held ?? recallSealed(gameId, cycleNo) ?? (await restoreSealed(gameId, cycleNo));
          if (sealed === undefined || sealed === null) throw new Error(COPY.errors.noSeal);
          try {
            RevealAcceptedSchema.parse(await revealPick(gameId, sealed.pick, sealed.nonce));
          } catch (error) {
            throw new Error(describeError(error) || COPY.errors.revealRefused, { cause: error });
          }
          forgetSealed(gameId, cycleNo);
          setRestored(null);
          return { type: 'reveal', pick: sealed.pick, nonce: sealed.nonce };
        }
        default:
          return { type: 'emote', emote: intent.emote };
      }
    },
    [gameId, cycleNo, held],
  );

  const onMessage = useCallback(
    (message: RpsClientMessage): void => {
      switch (message.type) {
        case 'commit':
          room.nudge('commit', cycleNo);
          return;
        case 'reveal':
          room.nudge('reveal', cycleNo);
          return;
        default:
          room.emote(message.emote);
      }
    },
    [room, cycleNo],
  );

  // Reveal on request: once per cycle, when the room asks and this device can answer.
  const autoRevealed = useRef<number>(0);
  useEffect(() => {
    if (view.phase !== 'reveal' || view.myCommit !== 'committed') return;
    if (autoRevealed.current === cycleNo || held === null) return;
    autoRevealed.current = cycleNo;
    void (async () => {
      try {
        onMessage(await compose({ kind: 'reveal' }));
        play('reveal');
      } catch {
        // The Reveal button remains; a refusal there is shown by the panel.
      }
    })();
  }, [view.phase, view.myCommit, cycleNo, held, compose, onMessage, play]);

  /* --------------------------------------------------------- rendering */
  const emotes = useMemo(
    () => cosmetics.emotes.map(({ id, label }) => ({ id, label })),
    [cosmetics.emotes],
  );
  const emoteLook = emoteShown === null ? undefined : lookup.emote(emoteShown.id);
  const openEvent = (): void => router.push(`/events/${encodeURIComponent(game.eventId)}`);
  const connectionLine = room.status === 'connected' ? null : COPY.connection[room.status];

  const hudActions = (
    <>
      <IconButton
        label={muted ? COPY.hud.unmute : COPY.hud.mute}
        active={muted}
        size="sm"
        variant="ghost"
        onPress={() => mutedPreference.write(!muted)}
        testID="rps-mute"
      >
        <Icon name={muted ? 'volume-x' : 'volume-2'} size={18} />
      </IconButton>
      {canDraw3d ? (
        <Button
          size="sm"
          variant="ghost"
          onPress={() => prefer2dPreference.write(!prefer2d)}
          testID="rps-render-toggle"
        >
          {prefer2d ? COPY.hud.show3d : COPY.hud.show2d}
        </Button>
      ) : null}
      <Button size="sm" variant="ghost" onPress={openEvent} testID="rps-open-event">
        {COPY.hud.event}
      </Button>
    </>
  );

  const terminal =
    view.phase === 'fallback' || view.phase === 'cancelled' || view.phase === 'expired';
  const sheetPhase = view.phase === 'cycle_result' || view.phase === 'match_result';

  return (
    <View testID={testID} style={{ flex: 1, backgroundColor: theme.colors.canvas }}>
      {/* Detox waits on these: an existing marker per room status, and the mode drawn. */}
      <View testID={`rps-room-${room.status}`} />
      <View testID={`rps-mode-${renderMode}`} />

      {/* Above the 3D arena rather than over it: the crowd is behind the fighters' heads. */}
      {!terminal && renderMode === '3d' ? (
        <RpsHud bar state={shown} reminders={game.rules.reminders} actions={hudActions} />
      ) : null}

      {terminal ? (
        <RpsFallbackNotice
          state={view}
          graceMinutes={game.rules.outageGraceMinutes}
          now={now}
          style={{ margin: theme.space[4] }}
          actions={
            <Button variant="secondary" fullWidth onPress={openEvent}>
              {COPY.sheet.openEvent}
            </Button>
          }
        />
      ) : renderMode === '3d' ? (
        <RpsArena3D
          state={view}
          pose={pose}
          scene={scene}
          cycleSeconds={cycleSeconds}
          now={now}
          compose={compose}
          onMessage={onMessage}
          emotes={emotes}
          onHaptic={play}
          onSound={play}
          onUnavailable={onUnavailable}
          onStage={told.onStage}
          description={describeScene(shown)}
          testID="rps"
        />
      ) : (
        <RpsArena2D
          state={view}
          compose={compose}
          onMessage={onMessage}
          cycleSeconds={cycleSeconds}
          now={now}
          emotes={emotes}
          onHaptic={play}
          onSound={play}
          reducedMotion={reducedMotion}
          testID="rps"
        />
      )}

      {!terminal && renderMode === '2d' ? (
        <RpsHud state={view} reminders={game.rules.reminders} actions={hudActions} />
      ) : null}

      {connectionLine !== null ? (
        <Text
          accessibilityLiveRegion="polite"
          testID="rps-connection"
          style={{
            ...theme.type.caption,
            color: theme.colors.foregroundMuted,
            backgroundColor: theme.colors.surfaceMuted,
            borderRadius: theme.radius.pill,
            paddingHorizontal: theme.space[3],
            paddingVertical: theme.space[1],
            position: 'absolute',
            bottom: theme.space[2],
            alignSelf: 'center',
          }}
        >
          {connectionLine}
        </Text>
      ) : null}

      {emoteShown !== null ? (
        <Text
          accessibilityLiveRegion="polite"
          testID="rps-emote"
          style={{
            ...theme.type.bodySm,
            color: theme.colors.foreground,
            backgroundColor: theme.colors.surface,
            borderRadius: theme.radius.pill,
            paddingHorizontal: theme.space[3],
            paddingVertical: theme.space[1],
            position: 'absolute',
            right: theme.space[4],
            top: theme.space[10],
          }}
        >
          {`${emoteLook?.glyph ?? ''} ${view.opponent.name}: ${emoteLook?.label ?? ''}`}
        </Text>
      ) : null}

      {view.phase === 'match_result' && view.victory !== undefined && !told.telling ? (
        <RpsVictoryBurst
          animation={view.victory}
          reducedMotion={reducedMotion}
          testID="rps-victory"
        />
      ) : null}

      {sheetPhase ? (
        <RpsResultSheet
          state={view}
          open={sheetOpen}
          onClose={() => {
            setSheetOpen(false);
            if (view.phase === 'cycle_result') setAnnounced(null);
            if (view.phase === 'match_result') onMatchSheetClosed?.();
          }}
          testID="rps-result-sheet"
          actions={
            view.phase === 'match_result' ? (
              <Button
                fullWidth
                onPress={() => {
                  // A native modal outlives a push: shut it before the event screen opens.
                  setSheetOpen(false);
                  openEvent();
                }}
                testID="rps-sheet-open-event"
              >
                {COPY.sheet.openEvent}
              </Button>
            ) : (
              <Button
                fullWidth
                onPress={() => {
                  setSheetOpen(false);
                  setAnnounced(null);
                }}
                testID="rps-next-cycle"
              >
                {COPY.sheet.nextCycle}
              </Button>
            )
          }
        />
      ) : null}

      {payment === null ? null : (
        <View
          testID="rps-payment-slot"
          style={{
            position: 'absolute',
            left: theme.space[4],
            right: theme.space[4],
            bottom: theme.space[10],
            alignItems: 'flex-start',
          }}
        >
          <RpsPaymentSheet
            view={payment}
            suppressed={sheetPending || (sheetPhase && sheetOpen)}
            onChanged={(next) => onPaymentChanged?.(next)}
          />
        </View>
      )}
    </View>
  );
}
