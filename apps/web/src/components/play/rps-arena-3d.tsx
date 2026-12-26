'use client';

/**
 * The 3D arena — what `rps.render_mode = "3d"` draws (PDD §9.3; P62 · TASK-062).
 *
 * The hall and its two characters (`FaceOff`) over the same controls the 2D
 * arena uses (`RpsPickPanel`), so a pick is made with the same radio group, the
 * same Commit button and the same test ids whatever is drawn. The hall is
 * `aria-hidden`: what a screen reader gets is the panel, the HUD, and one
 * polite sentence describing the scene, because a canvas has no accessible
 * tree.
 *
 * Until TASK-298 (PRD §12 q1502) the room behind the characters was a WebGL
 * scene. It is now projected and painted on 2D canvases, so that its smoke can
 * pass in front of a character and its floor behind. When a browser gives no
 * canvas the arena says so through `onUnavailable`, which switches the page to
 * the 2D arena — the "low-end devices fall back to 2D" half of PDD §9.3.
 */

import { useState } from 'react';
import {
  RPS_HANDS,
  type RpsClientMessage,
  type RpsHandKind,
  type RpsViewState,
} from '@jeiger/contracts';
import {
  CountdownRing,
  RpsHand,
  RpsPickPanel,
  type RpsFeedback,
  type RpsMessageComposer,
} from '@jeiger/ui';

import type { ScenePose } from '@/lib/game/scene-pose';
import { ArenaDoors } from '@/components/play/arena-doors';
import { FaceOff, type FaceOffStage } from '@/components/play/face-off';

export interface RpsArena3DProps {
  readonly state: RpsViewState;
  readonly pose: ScenePose;
  readonly reducedMotion: boolean;
  readonly cycleSeconds: number;
  readonly now: number;
  readonly compose: RpsMessageComposer;
  readonly onMessage: (message: RpsClientMessage) => void;
  readonly emotes?: readonly { id: string; label: string }[];
  readonly onSound?: (feedback: RpsFeedback) => void;
  readonly onUnavailable: () => void;
  /** Told each stage of the round, so the page can keep the score until it is seen. */
  readonly onStage?: (stage: FaceOffStage) => void;
  /** The polite sentence a screen reader gets in place of the scene. */
  readonly description: string;
}

export function RpsArena3D({
  state,
  pose,
  reducedMotion,
  cycleSeconds,
  now,
  compose,
  onMessage,
  emotes,
  onSound,
  onUnavailable,
  onStage,
  description,
}: RpsArena3DProps) {
  /*
   * PRD §12 q1345: from this viewer's Commit until the winner is declared the
   * ring of coins plays and the three pick keys light like a piano. The panel's
   * own tiles carry the keys while the window is open; after it closes (the
   * reveal, the round) a row of the same three stands in for them.
   */
  const armed =
    (state.phase === 'commit' && state.myCommit === 'committed') || state.phase === 'reveal';
  const [stage, setStage] = useState<FaceOffStage>('live');
  // The tile this viewer is on, so their character becomes it. It stays in this
  // tab: only the Commit's hash is ever sent, and once sealed it is a fist.
  const [picked, setPicked] = useState<RpsHandKind | null>(null);
  const keysShown = (armed || stage !== 'live') && state.phase !== 'commit';

  const remaining =
    state.closesAt === null
      ? null
      : Math.max(0, Math.round((Date.parse(state.closesAt) - now) / 1000));

  return (
    <div
      data-slot="rps-arena-3d"
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas"
    >
      <div className="relative min-h-[max(26rem,56dvh)] flex-1">
        {/* The newest decided cycle: `cycles` keeps the one that ended the match,
            which `lastCycleResult` (the cycle being announced) does not. */}
        <FaceOff
          pose={pose}
          result={state.cycles?.at(-1) ?? state.lastCycleResult}
          reducedMotion={reducedMotion}
          picked={state.phase === 'commit' && state.myCommit === 'none' ? picked : null}
          armed={armed}
          onStage={(next) => {
            setStage(next);
            onStage?.(next);
          }}
          onUnavailable={onUnavailable}
        />
        <ArenaDoors reducedMotion={reducedMotion} />
      </div>
      <p className="sr-only" aria-live="polite">
        {description}
      </p>

      {state.phase === 'commit' && remaining !== null ? (
        <CountdownRing
          total={cycleSeconds}
          remaining={remaining}
          size={88}
          stroke={6}
          label="to commit"
          announce="left to commit your pick"
          className="absolute bottom-3 right-3"
          data-testid="rps-ring"
        />
      ) : null}

      <div className="relative flex flex-col items-center gap-4 px-4 pb-6 pt-5">
        {keysShown ? (
          <div aria-hidden className="flex gap-5" data-testid="rps-keys">
            {RPS_HANDS.map((kind) => (
              <span key={kind} data-rps-key={kind} className="rounded-lg">
                <RpsHand kind={kind} size={64} />
              </span>
            ))}
          </div>
        ) : null}
        <RpsPickPanel
          state={state}
          compose={compose}
          onMessage={onMessage}
          emotes={emotes}
          onSound={onSound}
          onPick={setPicked}
          tileSize={84}
          className="w-full"
        />
      </div>
    </div>
  );
}
