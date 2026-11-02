'use client';

/**
 * The 3D arena — what `rps.render_mode = "3d"` draws (PDD §9.3; P62 · TASK-062).
 *
 * A canvas behind the same controls the 2D arena uses (`RpsPickPanel`), so a
 * pick is made with the same radio group, the same Commit button and the same
 * test ids whatever is drawn. The canvas is `aria-hidden`: what a screen
 * reader gets is the panel, the HUD, and one polite sentence describing the
 * scene, because a WebGL context has no accessible tree.
 *
 * When the device has no WebGL 2 the scene cannot be built and the arena says
 * so through `onUnavailable`, which switches the page to the 2D arena — the
 * "low-end devices fall back to 2D" half of PDD §9.3.
 */

import { useEffect, useRef, useState } from 'react';
import { RPS_HANDS, type RpsClientMessage, type RpsViewState } from '@jeiger/contracts';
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
import { createScene, type SceneHandle } from '@/components/play/use-three-scene';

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
  description,
}: RpsArena3DProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<SceneHandle | null>(null);
  const unavailable = useRef(onUnavailable);
  useEffect(() => {
    unavailable.current = onUnavailable;
  });

  useEffect(() => {
    const element = canvas.current;
    if (element === null) return;
    const handle = createScene(element);
    if (handle === null) {
      unavailable.current();
      return;
    }
    scene.current = handle;
    return () => {
      scene.current = null;
      handle.dispose();
    };
  }, []);

  useEffect(() => {
    scene.current?.apply(pose, reducedMotion);
  }, [pose, reducedMotion]);

  /*
   * PRD §12 q1345: from this viewer's Commit until the winner is declared the
   * ring of coins plays and the three pick keys light like a piano. The panel's
   * own tiles carry the keys while the window is open; after it closes (the
   * reveal, the swing) a row of the same three stands in for them.
   */
  const armed =
    (state.phase === 'commit' && state.myCommit === 'committed') || state.phase === 'reveal';
  const [stage, setStage] = useState<FaceOffStage>('live');
  const keysShown = (armed || stage === 'pump') && state.phase !== 'commit';

  const remaining =
    state.closesAt === null
      ? null
      : Math.max(0, Math.round((Date.parse(state.closesAt) - now) / 1000));

  return (
    <div
      data-slot="rps-arena-3d"
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas"
    >
      <div className="relative flex min-h-72 flex-1 flex-col">
        <canvas ref={canvas} aria-hidden className="block h-full min-h-72 w-full flex-1" />
        {/* The newest decided cycle: `cycles` keeps the one that ended the match,
            which `lastCycleResult` (the cycle being announced) does not. */}
        <FaceOff
          pose={pose}
          result={state.cycles?.at(-1) ?? state.lastCycleResult}
          reducedMotion={reducedMotion}
          armed={armed}
          onStage={setStage}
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

      <div className="relative flex flex-col items-center gap-2 p-4">
        {keysShown ? (
          <div aria-hidden className="flex gap-3" data-testid="rps-keys">
            {RPS_HANDS.map((kind) => (
              <span key={kind} data-rps-key={kind} className="rounded-lg">
                <RpsHand kind={kind} size={56} />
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
          tileSize={72}
          className="w-full"
        />
      </div>
    </div>
  );
}
