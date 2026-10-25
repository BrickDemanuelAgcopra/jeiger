/**
 * The 3D arena — what `rps.render_mode = "3d"` draws on a phone (PDD §9.3;
 * P63 · TASK-063).
 *
 * A GL view behind the same controls the 2D arena uses (`RpsPickPanel` from
 * `@jeiger/ui-native`), so a pick is made with the same tiles, the same
 * Commit button and the same test ids whatever is drawn. The GL view is
 * hidden from the accessibility tree: what VoiceOver and TalkBack get is the
 * panel, the HUD and one polite sentence describing the scene, because a GL
 * context has no accessible tree.
 *
 * ## When the device cannot draw it
 *
 * `expo-gl` throws from `onContextCreate` on a device or emulator with no
 * usable GL, and React Three Fiber's `Canvas` surfaces that as a render
 * error. `SceneBoundary` catches it and tells the arena through
 * `onUnavailable`, which switches the screen to the 2D arena — the "low-end
 * devices fall back to 2D" half of PDD §9.3, as a fact the device reported
 * rather than a heuristic (PRD §12 q353).
 *
 * ## The GL stack is loaded when the scene is drawn, not when the app starts
 *
 * P73's first device run found that evaluating `@react-three/fiber/native`
 * throws on Android ("undefined is not a function", PRD §12 q441). Expo
 * Router evaluates every route module at startup, so a static import made
 * that throw a startup crash of the **whole app** — no screen, not only no
 * arena — which `expo export` (it bundles, it does not run) could not show.
 * The scene is therefore `require`d inside `SceneBoundary`: a module that
 * fails to evaluate is one more "this device cannot draw it", and the arena
 * falls back to 2D exactly as it does for a GL context that will not open.
 */

import { Component, type ComponentType, type ErrorInfo, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import type { RpsClientMessage, RpsViewState, ScenePose } from '@jeiger/contracts';
import {
  CountdownRing,
  RpsPickPanel,
  useTheme,
  type RpsFeedback,
  type RpsMessageComposer,
} from '@jeiger/ui-native';

import type { ArenaPalette } from '@/lib/game/cosmetics';
import { FaceOff } from '@/components/play/FaceOff';

interface SceneModules {
  readonly Canvas: ComponentType<Record<string, unknown>>;
  readonly RpsScene: ComponentType<{ pose: ScenePose; palette: ArenaPalette }>;
}

let loaded: SceneModules | Error | undefined;

/**
 * The R3F canvas and the scene, evaluated on first use and remembered —
 * including a failure, so a device that cannot load them is asked once.
 */
function sceneModules(): SceneModules {
  if (loaded === undefined) {
    try {
      /* oxlint-disable-next-line typescript/no-require-imports -- deferred on purpose; see the header */
      const fiber = require('@react-three/fiber/native') as { Canvas: SceneModules['Canvas'] };
      /* oxlint-disable-next-line typescript/no-require-imports -- the scene imports R3F too */
      const scene = require('@/components/play/RpsScene') as { RpsScene: SceneModules['RpsScene'] };
      loaded = { Canvas: fiber.Canvas, RpsScene: scene.RpsScene };
    } catch (error) {
      loaded = error instanceof Error ? error : new Error(String(error));
    }
  }
  if (loaded instanceof Error) throw loaded;
  return loaded;
}

/** The canvas and scene, drawn from the deferred modules (throws into `SceneBoundary`). */
function Scene({ pose, palette }: { pose: ScenePose; palette: ArenaPalette }) {
  const { Canvas, RpsScene } = sceneModules();
  return (
    <Canvas
      style={{ flex: 1 }}
      // Nothing in the scene moves between poses (the hands are `FaceOff`), so
      // it renders on demand: one frame per pose (TASK-155).
      frameloop="demand"
      camera={CAMERA}
      onCreated={({ camera }: { camera: { lookAt: (x: number, y: number, z: number) => void } }) =>
        camera.lookAt(0, 0.8, 0)
      }
    >
      <RpsScene pose={pose} palette={palette} />
    </Canvas>
  );
}

export interface RpsArena3DProps {
  readonly state: RpsViewState;
  readonly pose: ScenePose;
  readonly palette: ArenaPalette;
  readonly reducedMotion: boolean;
  readonly cycleSeconds: number;
  readonly now: number;
  readonly compose: RpsMessageComposer;
  readonly onMessage: (message: RpsClientMessage) => void;
  readonly emotes?: readonly { id: string; label: string }[];
  readonly onHaptic?: (feedback: RpsFeedback) => void;
  readonly onSound?: (feedback: RpsFeedback) => void;
  readonly onUnavailable: () => void;
  /** The polite sentence a screen reader gets in place of the scene. */
  readonly description: string;
  readonly testID?: string;
}

interface BoundaryProps {
  readonly onUnavailable: () => void;
  readonly children: ReactNode;
}

/** Turns a GL failure into a fallback rather than a red screen. */
class SceneBoundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error, _info: ErrorInfo): void {
    // The stack, not only the message: a module that fails to evaluate names
    // itself only there (q441).
    console.warn('The 3D arena could not be drawn on this device; showing 2D.', error.stack);
    this.props.onUnavailable();
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/** The camera the web scene uses, so both arenas frame the hands alike. */
const CAMERA = { position: [0, 3.4, 6.8] as [number, number, number], fov: 42, near: 0.1, far: 50 };

export function RpsArena3D({
  state,
  pose,
  palette,
  reducedMotion,
  cycleSeconds,
  now,
  compose,
  onMessage,
  emotes,
  onHaptic,
  onSound,
  onUnavailable,
  description,
  testID,
}: RpsArena3DProps) {
  const theme = useTheme();
  const remaining =
    state.closesAt === null
      ? null
      : Math.max(0, Math.round((Date.parse(state.closesAt) - now) / 1000));

  return (
    <View testID={testID} style={{ flex: 1, backgroundColor: theme.colors.canvas }}>
      <View
        style={{ flex: 1, minHeight: theme.control.xl * 5 }}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <SceneBoundary onUnavailable={onUnavailable}>
          <Scene pose={pose} palette={palette} />
        </SceneBoundary>

        {/* The hands (TASK-155): two characters over the scene, keyed to the
            newest decided cycle — `cycles` keeps the one that ended the match. */}
        <FaceOff
          pose={pose}
          palette={palette}
          result={state.cycles?.at(-1) ?? state.lastCycleResult}
          reducedMotion={reducedMotion}
          testID={`${testID ?? 'rps'}-face-off`}
        />

        {state.phase === 'commit' && remaining !== null ? (
          <CountdownRing
            total={cycleSeconds}
            remaining={remaining}
            size={theme.control.xl * 2}
            stroke={6}
            label="to commit"
            announce="left to commit your pick"
            style={{ position: 'absolute', right: theme.space[3], bottom: theme.space[3] }}
            testID={`${testID ?? 'rps'}-ring`}
          />
        ) : null}
      </View>

      <Text
        accessibilityLiveRegion="polite"
        style={{
          ...theme.type.caption,
          color: theme.colors.foregroundSubtle,
          textAlign: 'center',
          paddingHorizontal: theme.space[4],
          paddingTop: theme.space[2],
        }}
      >
        {description}
      </Text>

      <View style={{ padding: theme.space[4], gap: theme.space[2] }}>
        <RpsPickPanel
          state={state}
          compose={compose}
          onMessage={onMessage}
          emotes={emotes}
          onHaptic={onHaptic}
          onSound={onSound}
          tileSize={theme.control.xl + theme.space[4]}
          testID={testID}
        />
      </View>
    </View>
  );
}
