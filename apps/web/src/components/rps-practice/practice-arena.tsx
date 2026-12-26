'use client';

/**
 * The practice arena (`/games/practice`, PRD §12 q1345): the real 3D arena —
 * the same `RpsArena3D`, pick panel, face-off and motion a challenge draws —
 * played against the house, with nothing at stake.
 *
 * It exists so the face-off can be seen and tried without a Date Event: a
 * real game needs two people, a match and a sent date. The view state is held
 * here and walks the real phases (commit → reveal → cycle_result → the next
 * window), and each round is resolved by a Server Action with the contracts'
 * rule (`playPracticeRound`) — this file never decides a hand.
 */

import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useRef, useState } from 'react';
import type {
  RpsClientMessage,
  RpsCycleResult,
  RpsHandKind,
  RpsViewState,
} from '@jeiger/contracts';
import type { RpsIntent, RpsMessageComposer } from '@jeiger/ui';

import { playPracticeRound } from '@/actions/rps-practice.actions';
import { useReducedMotion } from '@/lib/client/use-reduced-motion';
import { arenaCosmeticsOf } from '@/lib/game/cosmetics';
import { poseFor } from '@/lib/game/scene-pose';
import { ROUND_MS } from '@/components/play/face-off';
import { RpsArena3D } from '@/components/play/rps-arena-3d';
import { useToldScores } from '@/components/play/use-told-scores';

/** The house thinks for a moment, as a second player would. */
const HOUSE_COMMITS_MS = 1_100;
const REVEAL_MS = 700;
/** Once the round has been played out, the next window opens. */
const NEXT_ROUND_MS = ROUND_MS;
const SEALED = '0'.repeat(64);

interface Round {
  readonly cycleNo: number;
  readonly phase: 'commit' | 'reveal' | 'cycle_result';
  readonly myCommit: RpsViewState['myCommit'];
  readonly opponentCommitted: boolean;
  readonly pick: RpsHandKind | null;
  readonly cycles: readonly RpsCycleResult[];
  readonly last: RpsCycleResult | undefined;
}

const FIRST: Round = {
  cycleNo: 1,
  phase: 'commit',
  myCommit: 'none',
  opponentCommitted: false,
  pick: null,
  cycles: [],
  last: undefined,
};

const lookup = arenaCosmeticsOf(null, null).lookup;

export function PracticeArena({ now }: { readonly now: number }) {
  const t = useTranslations('games.practice');
  const reducedMotion = useReducedMotion();
  const [round, setRound] = useState<Round>(FIRST);
  const [failed, setFailed] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const picked = useRef<RpsHandKind | null>(null);

  const scores = useMemo(
    () => ({
      me: round.cycles.filter((cycle) => cycle.outcome === 'win').length,
      opponent: round.cycles.filter((cycle) => cycle.outcome === 'loss').length,
    }),
    [round.cycles],
  );

  const view: RpsViewState = useMemo(
    () => ({
      gameId: '00000000-0000-4000-8000-000000000001',
      eventId: '00000000-0000-4000-8000-000000000002',
      eventTitle: t('eventTitle'),
      phase: round.phase,
      cycleNo: round.cycleNo,
      bestOf: 3,
      closesAt: null,
      scores,
      myCommit: round.myCommit,
      opponentConnected: true,
      opponentCommitted: round.opponentCommitted,
      me: { name: t('you') },
      opponent: { name: t('house') },
      ...(round.last === undefined ? {} : { lastCycleResult: round.last }),
      cycles: round.cycles,
      renderMode: '3d',
      skins: { arena: 'default' },
    }),
    [round, scores, t],
  );

  const told = useToldScores(view, !reducedMotion);

  const pose = useMemo(
    () => poseFor(view, 60, now, round.myCommit === 'none' ? null : round.pick, lookup),
    [view, now, round.myCommit, round.pick],
  );

  const play = useCallback(async (pick: RpsHandKind, cycleNo: number) => {
    await new Promise((resolve) => setTimeout(resolve, HOUSE_COMMITS_MS));
    // Revealed at once, as the real arena's "reveal on request" does: the
    // panel then says it is waiting rather than offering a Reveal button.
    setRound((r) =>
      r.cycleNo === cycleNo
        ? { ...r, phase: 'reveal', myCommit: 'revealed', opponentCommitted: true }
        : r,
    );
    const [answer] = await Promise.all([
      playPracticeRound(pick),
      new Promise((resolve) => setTimeout(resolve, REVEAL_MS)),
    ]);
    if (answer === null) {
      setFailed(true);
      return;
    }
    const result: RpsCycleResult = {
      cycleNo,
      myPick: pick,
      opponentPick: answer.opponentPick,
      outcome: answer.outcome,
      reason: 'played',
    };
    setRound((r) => ({
      ...r,
      phase: 'cycle_result',
      myCommit: 'revealed',
      cycles: [...r.cycles, result],
      last: result,
    }));
    await new Promise((resolve) => setTimeout(resolve, NEXT_ROUND_MS));
    setRound((r) => ({
      ...r,
      cycleNo: cycleNo + 1,
      phase: 'commit',
      myCommit: 'none',
      opponentCommitted: false,
      pick: null,
      last: undefined,
    }));
  }, []);

  const compose: RpsMessageComposer = useCallback(
    async (intent: RpsIntent): Promise<RpsClientMessage> => {
      if (intent.kind === 'commit') {
        picked.current = intent.pick;
        return { type: 'commit', hash: SEALED };
      }
      if (intent.kind === 'reveal') throw new Error(t('noReveal'));
      return { type: 'emote', emote: intent.emote };
    },
    [t],
  );

  const onMessage = useCallback(
    (message: RpsClientMessage): void => {
      const pick = picked.current;
      if (message.type !== 'commit' || pick === null) return;
      setFailed(false);
      setRound((r) => ({ ...r, myCommit: 'committed', pick }));
      void play(pick, round.cycleNo);
    },
    [play, round.cycleNo],
  );

  if (unavailable) {
    return (
      <p className="type-body-sm text-foreground-muted" data-testid="practice-no-3d">
        {t('no3d')}
      </p>
    );
  }

  return (
    <div
      className="relative flex min-h-[70dvh] flex-col overflow-hidden rounded-lg border border-border"
      data-testid="practice-arena"
    >
      <div
        className="grid grid-cols-[1fr_auto_1fr] items-center gap-6 border-b border-border bg-canvas px-5 py-4"
        data-testid="practice-score"
      >
        <span className="sr-only">
          {t('score', { mine: told.scores.me, theirs: told.scores.opponent })}
        </span>
        <span aria-hidden className="text-right type-body-sm font-medium text-foreground">
          {t('you')}
        </span>
        <span aria-hidden className="type-h2 tabular-nums text-foreground">
          {`${told.scores.me} – ${told.scores.opponent}`}
        </span>
        <span aria-hidden className="type-body-sm font-medium text-foreground">
          {t('house')}
        </span>
      </div>
      <RpsArena3D
        state={view}
        pose={pose}
        reducedMotion={reducedMotion}
        cycleSeconds={60}
        now={now}
        compose={compose}
        onMessage={onMessage}
        onUnavailable={() => setUnavailable(true)}
        onStage={told.onStage}
        description={t('score', { mine: scores.me, theirs: scores.opponent })}
      />
      {failed ? (
        <p role="alert" className="bg-canvas px-4 pb-4 text-center type-body-sm text-danger">
          {t('failed')}
        </p>
      ) : null}
    </div>
  );
}
