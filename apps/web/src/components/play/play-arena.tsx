'use client';

/**
 * The Play page's client half (`RPS-2`, `RPS-3`, `RPS-5`, `RPS-6`; P62 · TASK-062).
 *
 * Everything the design layer refused to own lives here: the socket
 * (`useRpsRoom`), the clock, the crypto (`commitment.ts`), the nonce
 * (`nonce-store.ts`), the sounds, and the choice between the 3D scene and the
 * 2D arena. What it hands the design layer is one `RpsViewState`, projected
 * by `toViewState` from the room's snapshot, and what it takes back is
 * `RpsClientMessage` — nothing else crosses.
 *
 * ## A move is API first, room second
 *
 * `compose` does the network call: it seals the pick, posts the hash to
 * `POST /api/games/:id/commit`, and only then returns the message — so a
 * refusal (a closed window, a second commit) surfaces in the panel's alert
 * instead of being swallowed, and the pick is forgotten again. `onMessage`
 * then nudges the room, which re-reads the API and shows both players the
 * change (ADR-067 §1). The room never sees the pick or the nonce.
 *
 * ## Reveal on request
 *
 * PDD §9.2: "when both commits … the room requests reveals". The request is
 * the room's phase flipping to `reveal`; this component answers it once per
 * cycle on its own if this tab holds the seal, and leaves the Reveal button
 * as the hand-driven path if that answer is refused. An unrevealed commit is
 * no pick when the window closes.
 *
 * ## Which arena
 *
 * `rules.renderMode` (`rps.render_mode`) says what the platform wants; the
 * device may still say no. 2D is drawn when the rule says so, when the viewer
 * prefers reduced motion (WCAG 2.3.3 — a scene that idles and tweens is
 * motion), when the browser gives no canvas, or when the viewer chose it (a remembered
 * preference, not a rule). PRD §12 q353.
 *
 * ## Each seat's cosmetics
 *
 * The room reports what each seat has equipped (P102a); the page hands this
 * component the catalogue it read, and `lib/game/cosmetics.ts` turns each SKU
 * into a colour or a glyph — the viewer's arena, each hand's glow, both
 * badges, the emotes this viewer may send, and the winner's victory animation
 * (P102c). Anything the catalogue does not know draws as the default.
 */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  chooseRenderMode,
  cycleResultFor,
  type CosmeticItem,
  RpsRoomEmoteRelaySchema,
  RpsRoomMatchDecidedSchema,
  RpsRoomResolvedCycleSchema,
  RoomTokenSchema,
  CommitAcceptedSchema,
  RevealAcceptedSchema,
  type GameView,
  type RpsClientMessage,
  type RpsHandKind,
  type RpsRoomMatchDecided,
  type RpsRoomResolvedCycle,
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
  type RpsIntent,
  type RpsMessageComposer,
} from '@jeiger/ui';

import { mutationHeaders } from '@/lib/client/csrf-client';
import { definePreference } from '@/lib/client/preference';
import { useReducedMotion } from '@/lib/client/use-reduced-motion';
import { commitHash, newNonce } from '@/lib/game/commitment';
import { forgetSealed, recallSealed, rememberSealed } from '@/lib/game/nonce-store';
import { poseFor } from '@/lib/game/scene-pose';
import {
  createSoundboard,
  mutedPreference,
  type Soundboard,
  type SoundCue,
} from '@/lib/game/sound';
import { arenaCosmeticsOf } from '@/lib/game/cosmetics';
import { toResolution, toViewState, type ArenaPresentation } from '@/lib/game/view-state';
import { ROUND_HOLD_MS } from '@/components/play/face-off';
import { RpsArena3D } from '@/components/play/rps-arena-3d';
import { useToldScores } from '@/components/play/use-told-scores';
import { useRpsRoom, type UseRpsRoomOptions } from '@/components/play/use-rps-room';

export interface PlayArenaProps {
  readonly game: GameView;
  readonly presentation: ArenaPresentation;
  readonly roomToken: string | null;
  readonly colyseusUrl: string;
  /** Server render time, so the first paint hydrates identically (P53). */
  readonly now: number;
  /**
   * The viewer's catalogue read (`GET /me/virtual-goods`): the items to draw
   * the room's SKUs with, and the emote ids this viewer may send. `null`
   * without one — the defaults (P102c).
   */
  readonly catalogue?: readonly CosmeticItem[] | null;
  readonly emoteIds?: readonly string[] | null;
  /**
   * TASK-211 · `RPS-5`: the "who pays" pop-up the page mounts once the match
   * is decided (`RpsPaymentDialog`). Shown only while the result sheet is
   * closed, so two modals never stack; closing the match's sheet re-reads
   * the page, which is how a live match gets its question.
   */
  readonly payment?: React.ReactNode;
  /** Test seams; the page passes nothing. */
  readonly createClient?: UseRpsRoomOptions['createClient'];
  readonly retryDelaysMs?: UseRpsRoomOptions['retryDelaysMs'];
  readonly soundboard?: Soundboard;
}

/** "Show me the 2D view" — a viewer preference, never a rule (PRD §12 q353). */
export const prefer2dPreference = definePreference('jeiger.rps.prefer_2d');
const EMOTE_MS = 2_500;
/** How often to re-read the API while the room is unreachable. */
const REFRESH_MS = 15_000;

async function readError(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { message?: unknown };
    return typeof body.message === 'string' && body.message.length > 0 ? body.message : fallback;
  } catch {
    return fallback;
  }
}

export function PlayArena({
  game,
  presentation,
  roomToken,
  colyseusUrl,
  now: serverNow,
  catalogue = null,
  emoteIds = null,
  payment = null,
  createClient,
  retryDelaysMs,
  soundboard,
}: PlayArenaProps) {
  const t = useTranslations('play');
  const router = useRouter();
  const gameId = game.id;
  const { seat } = presentation;
  const cosmetics = useMemo(() => arenaCosmeticsOf(catalogue, emoteIds), [catalogue, emoteIds]);
  const { lookup } = cosmetics;

  /* ------------------------------------------------------------ the clock */
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  /* ------------------------------------------------------------ the sound */
  const sounds = useRef<Soundboard | null>(soundboard ?? null);
  const muted = mutedPreference.use();
  // Created on the first cue, which always follows a gesture (autoplay policy).
  const play = useCallback((cue: SoundCue) => {
    sounds.current ??= createSoundboard();
    sounds.current.play(cue);
  }, []);
  const toggleMute = (): void => mutedPreference.write(!muted);

  /* ---------------------------------------------------------- the messages */
  const [announced, setAnnounced] = useState<RpsRoomResolvedCycle | null>(null);
  const [decided, setDecided] = useState<RpsRoomMatchDecided | null>(null);
  // A page opened after the match is decided shows the result at once; a live
  // page opens the sheet when the room announces the decision.
  const [sheetOpen, setSheetOpen] = useState(game.outcome !== undefined);
  /*
   * TASK-154: in the 3D arena the characters play the round out before the result
   * is told, so the sheet waits out the reveal clip instead of covering it. The
   * 2D arena and reduced motion open it at once. `sheetHold` is set below, once
   * the arena is chosen; the room's handler reads it through the ref.
   */
  const sheetHold = useRef(0);
  const sheetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const openSheet = useCallback((): void => {
    clearTimeout(sheetTimer.current);
    if (sheetHold.current === 0) setSheetOpen(true);
    else sheetTimer.current = setTimeout(() => setSheetOpen(true), sheetHold.current);
  }, []);
  useEffect(() => () => clearTimeout(sheetTimer.current), []);
  const [emoteShown, setEmoteShown] = useState<{ id: string; at: number } | null>(null);

  const onRoomMessage = useCallback(
    (type: string, payload: unknown): void => {
      switch (type) {
        case 'cycle_resolved': {
          const cycle = RpsRoomResolvedCycleSchema.safeParse(payload);
          if (!cycle.success) return;
          setAnnounced(cycle.data);
          openSheet();
          const mine = cycleResultFor(seat, {
            cycleNo: cycle.data.cycleNo,
            challengerPick: cycle.data.challengerPick,
            challengeePick: cycle.data.challengeePick,
            resolution: toResolution(cycle.data),
          });
          play(mine.outcome === 'win' ? 'win' : mine.outcome === 'loss' ? 'loss' : 'draw');
          return;
        }
        case 'match_decided': {
          const match = RpsRoomMatchDecidedSchema.safeParse(payload);
          if (!match.success) return;
          setAnnounced(null);
          setDecided(match.data);
          openSheet();
          play(match.data.winner === seat ? 'win' : 'loss');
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
    const response = await fetch(`/api/games/${encodeURIComponent(gameId)}/room-token`, {
      credentials: 'same-origin',
    });
    if (!response.ok) return null;
    const parsed = RoomTokenSchema.safeParse(await response.json());
    return parsed.success ? parsed.data.token : null;
  }, [gameId]);

  const room = useRpsRoom({
    gameId,
    url: colyseusUrl,
    initialToken: roomToken,
    refreshToken,
    onMessage: onRoomMessage,
    createClient,
    retryDelaysMs,
  });

  // While the room is unreachable the page still has the API: re-read it so
  // a window that opened or closed meanwhile is drawn (the room moves nothing).
  useEffect(() => {
    if (room.status === 'connected') return;
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [room.status, router]);

  /* --------------------------------------------------------- which arena */
  const reducedMotion = useReducedMotion();
  const [canvasMissing, setCanvasMissing] = useState(false);
  const prefer2d = prefer2dPreference.use();
  const { mode: renderMode, canDraw3d } = chooseRenderMode({
    rule: game.rules.renderMode,
    reducedMotion,
    glUnavailable: canvasMissing,
    prefer2d,
  });
  const onUnavailable = useCallback(() => setCanvasMissing(true), []);
  useEffect(() => {
    sheetHold.current = renderMode === '3d' && !reducedMotion ? ROUND_HOLD_MS : 0;
  }, [renderMode, reducedMotion]);

  /* --------------------------------------------------------- the view */
  const cycleNo = room.snapshot?.cycleNo ?? game.currentCycle?.cycleNo ?? 0;
  const localPick: RpsHandKind | null = recallSealed(gameId, cycleNo)?.pick ?? null;

  const view = useMemo(
    () =>
      toViewState(
        {
          game,
          snapshot: room.snapshot,
          presentation,
          renderMode,
          announced,
          decided,
          localPick,
        },
        lookup,
      ),
    [game, room.snapshot, presentation, renderMode, announced, decided, localPick, lookup],
  );
  const told = useToldScores(view, renderMode === '3d' && !reducedMotion);

  const cycleSeconds = useMemo(() => {
    const opens = room.snapshot?.opensAt ?? game.currentCycle?.opensAt ?? null;
    const closes = room.snapshot?.closesAt ?? game.currentCycle?.closesAt ?? null;
    if (opens === null || closes === null) return 0;
    return Math.max(1, Math.round((Date.parse(closes) - Date.parse(opens)) / 1000));
  }, [room.snapshot, game.currentCycle]);

  const pose = useMemo(
    () => poseFor(view, cycleSeconds, now, localPick, lookup),
    [view, cycleSeconds, now, localPick, lookup],
  );

  /* --------------------------------------------------------- the moves */
  const compose: RpsMessageComposer = useCallback(
    async (intent: RpsIntent): Promise<RpsClientMessage> => {
      switch (intent.kind) {
        case 'commit': {
          const nonce = newNonce();
          const hash = await commitHash(intent.pick, nonce);
          rememberSealed(gameId, cycleNo, { pick: intent.pick, nonce });
          const response = await fetch(`/api/games/${encodeURIComponent(gameId)}/commit`, {
            method: 'POST',
            headers: mutationHeaders(),
            credentials: 'same-origin',
            body: JSON.stringify({ commit: hash }),
          });
          if (!response.ok) {
            forgetSealed(gameId, cycleNo);
            throw new Error(await readError(response, t('errors.commitRefused')));
          }
          CommitAcceptedSchema.parse(await response.json());
          return { type: 'commit', hash };
        }
        case 'reveal': {
          const sealed = recallSealed(gameId, cycleNo);
          if (sealed === undefined) throw new Error(t('errors.noSeal'));
          const response = await fetch(`/api/games/${encodeURIComponent(gameId)}/reveal`, {
            method: 'POST',
            headers: mutationHeaders(),
            credentials: 'same-origin',
            body: JSON.stringify(sealed),
          });
          if (!response.ok) throw new Error(await readError(response, t('errors.revealRefused')));
          RevealAcceptedSchema.parse(await response.json());
          forgetSealed(gameId, cycleNo);
          return { type: 'reveal', pick: sealed.pick, nonce: sealed.nonce };
        }
        default:
          return { type: 'emote', emote: intent.emote };
      }
    },
    [gameId, cycleNo, t],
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

  // Reveal on request: once per cycle, when the room asks and this tab can answer.
  const autoRevealed = useRef<number>(0);
  useEffect(() => {
    if (view.phase !== 'reveal' || view.myCommit !== 'committed') return;
    if (autoRevealed.current === cycleNo || recallSealed(gameId, cycleNo) === undefined) return;
    autoRevealed.current = cycleNo;
    void (async () => {
      try {
        onMessage(await compose({ kind: 'reveal' }));
        play('reveal');
      } catch {
        // The Reveal button remains; a refusal there is shown by the panel.
      }
    })();
  }, [view.phase, view.myCommit, cycleNo, gameId, compose, onMessage, play]);

  /* --------------------------------------------------------- rendering */
  const emotes = useMemo(
    () => cosmetics.emotes.map(({ id, label }) => ({ id, label })),
    [cosmetics.emotes],
  );
  const emoteLook = emoteShown === null ? undefined : lookup.emote(emoteShown.id);
  const eventHref = `/events/${encodeURIComponent(game.eventId)}` as const;
  const connectionLine =
    room.status === 'connected' ? null : t(`connection.${room.status}` as const);

  const hudActions = (
    <>
      <IconButton
        label={muted ? t('hud.unmute') : t('hud.mute')}
        active={muted}
        size="sm"
        variant="ghost"
        onClick={toggleMute}
        data-testid="rps-mute"
      >
        <Icon name={muted ? 'volume-x' : 'volume-2'} />
      </IconButton>
      {canDraw3d ? (
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={prefer2d}
          onClick={() => prefer2dPreference.write(!prefer2d)}
          data-testid="rps-render-toggle"
        >
          {prefer2d ? t('hud.show3d') : t('hud.show2d')}
        </Button>
      ) : null}
      <Button asChild size="sm" variant="ghost">
        <Link href={eventHref}>{t('hud.event')}</Link>
      </Button>
    </>
  );

  const terminal =
    view.phase === 'fallback' || view.phase === 'cancelled' || view.phase === 'expired';
  const sheetPhase = view.phase === 'cycle_result' || view.phase === 'match_result';

  return (
    <div
      className="relative flex min-h-[70dvh] flex-col overflow-hidden rounded-lg border border-border"
      data-testid="play-arena"
      data-render-mode={renderMode}
      data-room-status={room.status}
    >
      {terminal ? (
        <RpsFallbackNotice
          state={view}
          graceMinutes={game.rules.outageGraceMinutes}
          now={now}
          className="m-4"
          actions={
            <Button asChild variant="secondary">
              <Link href={eventHref}>{t('sheet.openEvent')}</Link>
            </Button>
          }
        />
      ) : renderMode === '3d' ? (
        <RpsArena3D
          state={view}
          pose={pose}
          reducedMotion={reducedMotion}
          cycleSeconds={cycleSeconds}
          now={now}
          compose={compose}
          onMessage={onMessage}
          emotes={emotes}
          onSound={play}
          onUnavailable={onUnavailable}
          onStage={told.onStage}
          description={t('scene.description', {
            phase: view.phase,
            cycle: view.cycleNo,
            opponent: view.opponent.name,
            mine: view.scores.me,
            theirs: view.scores.opponent,
          })}
        />
      ) : (
        <RpsArena2D
          state={view}
          compose={compose}
          onMessage={onMessage}
          cycleSeconds={cycleSeconds}
          now={now}
          emotes={emotes}
          onSound={play}
          className="flex-1"
        />
      )}

      {!terminal ? (
        <RpsHud
          state={{ ...view, scores: told.scores }}
          reminders={game.rules.reminders}
          actions={hudActions}
          // The scene has no room under it for a scoreboard: there it is a bar on top.
          className={renderMode === '3d' ? 'relative order-first bg-canvas' : undefined}
        />
      ) : null}

      {connectionLine !== null ? (
        <output
          className="absolute bottom-2 left-1/2 block -translate-x-1/2 rounded-pill bg-surface-muted px-3 py-1 type-caption text-foreground-muted"
          data-testid="rps-connection"
        >
          {connectionLine}
        </output>
      ) : null}

      {emoteShown !== null ? (
        <output
          className="absolute right-4 top-20 block rounded-pill bg-surface px-3 py-1 type-body-sm shadow-md"
          data-testid="rps-emote"
        >
          <span aria-hidden>{emoteLook?.glyph} </span>
          {t('emote.received', {
            name: view.opponent.name,
            emote: emoteLook?.label ?? '',
          })}
        </output>
      ) : null}

      {view.phase === 'match_result' && view.victory !== undefined ? (
        <RpsVictoryBurst animation={view.victory} reducedMotion={reducedMotion} />
      ) : null}

      {sheetPhase ? (
        <RpsResultSheet
          state={view}
          open={sheetOpen}
          onOpenChange={(open) => {
            setSheetOpen(open);
            if (!open && view.phase === 'cycle_result') setAnnounced(null);
            if (!open && view.phase === 'match_result') router.refresh();
          }}
          actions={
            view.phase === 'match_result' ? (
              <Button asChild>
                <Link href={eventHref}>{t('sheet.openEvent')}</Link>
              </Button>
            ) : (
              <Button
                onClick={() => {
                  setSheetOpen(false);
                  setAnnounced(null);
                }}
                data-testid="rps-next-cycle"
              >
                {t('sheet.nextCycle')}
              </Button>
            )
          }
        />
      ) : null}

      {sheetPhase && sheetOpen ? null : payment}
    </div>
  );
}
