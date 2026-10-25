/**
 * The two hands of the phone's 3D arena, as cartoon characters over the scene
 * (TASK-155, PRD §12 q1251) — the twin of the web's `face-off.tsx`.
 *
 * The canvas is the stage — floor, grid, the pick-window ring — and these
 * stand on it, one per seat, the opponent's mirrored to face the viewer's.
 * `rps-face-off.ts` in `@jeiger/contracts`, shared with the web, says what each
 * does; this only adds the clock. When a new cycle result arrives both fists
 * pump for `PUMP_MS`, then the two signs show for `SHOW_MS` (the winner
 * bursts), then the seats follow the live pose again. A result the arena
 * opened on is not replayed. Under reduced motion there is no pump.
 *
 * Decoration: hidden from accessibility, no touches. A screen reader has the
 * arena's description sentence; the picks are made in `RpsPickPanel` below.
 */
import {
  PUMP_MS,
  SHOW_MS,
  seatView,
  seatsForResult,
  type RpsCycleResult,
  type ScenePose,
  type SeatAct,
  type SeatView,
} from '@jeiger/contracts';
import { RpsBurst, RpsCharacter, type RpsCharacterAct, useTheme } from '@jeiger/ui-native';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import type { ArenaPalette } from '@/lib/game/cosmetics';

export interface FaceOffProps {
  readonly pose: ScenePose;
  readonly palette: ArenaPalette;
  /** The server's newest decided cycle, from this viewer's side (`cycles.at(-1)`). */
  readonly result: RpsCycleResult | undefined;
  readonly reducedMotion: boolean;
  readonly testID?: string;
}

type Stage = 'live' | 'pump' | 'show';

/** A seat's act as the native character's motion. */
const MOTION: Readonly<Record<SeatAct, RpsCharacterAct>> = {
  idle: 'rest',
  sealed: 'rest',
  pump: 'pump',
  win: 'pop',
  lose: 'dizzy',
  draw: 'hop',
};

export function FaceOff({ pose, palette, result, reducedMotion, testID }: FaceOffProps) {
  const theme = useTheme();
  const [stage, setStage] = useState<Stage>('live');
  // The cycle on screen when this arena opened: not replayed.
  const seen = useRef(result?.cycleNo ?? 0);
  const cycleNo = result?.cycleNo ?? 0;

  useEffect(() => {
    if (cycleNo <= seen.current) return undefined;
    seen.current = cycleNo;
    const pump = reducedMotion ? 0 : PUMP_MS;
    setStage(pump === 0 ? 'show' : 'pump');
    const toShow = setTimeout(() => setStage('show'), pump);
    const toLive = setTimeout(() => setStage('live'), pump + SHOW_MS);
    return () => {
      clearTimeout(toShow);
      clearTimeout(toLive);
    };
  }, [cycleNo, reducedMotion]);

  const shot = stage === 'show' && result !== undefined ? seatsForResult(result) : null;
  const pumping = stage === 'pump';
  const id = testID ?? 'rps-face-off';

  return (
    <View
      testID={id}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: '14%',
        flexDirection: 'row',
        alignItems: 'flex-end',
        justifyContent: 'space-between',
        paddingHorizontal: theme.space[4],
      }}
    >
      <Seat
        view={shot?.me ?? seatView(pose.me, pumping)}
        glow={palette.hands.me}
        testID={`${id}-me`}
      />
      <Seat
        view={shot?.opponent ?? seatView(pose.opponent, pumping)}
        glow={palette.hands.opponent}
        mirrored
        testID={`${id}-opponent`}
      />
    </View>
  );
}

function Seat({
  view,
  glow,
  mirrored = false,
  testID,
}: {
  readonly view: SeatView;
  readonly glow: string;
  readonly mirrored?: boolean;
  readonly testID: string;
}) {
  const theme = useTheme();
  const size = theme.control.xl * 3;
  return (
    <View testID={`${testID}-${view.act}`} style={{ width: size, height: size }}>
      <RpsCharacter
        kind={view.kind}
        mood={view.mood}
        act={MOTION[view.act]}
        size={size}
        mirrored={mirrored}
        testID={testID}
      />
      {/* Played once, each time this seat starts winning a cycle. */}
      {view.act === 'win' ? <RpsBurst key={`${view.kind}-win`} size={size} color={glow} /> : null}
    </View>
  );
}
