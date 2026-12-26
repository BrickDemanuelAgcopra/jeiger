/**
 * The 3D arena — what `rps.render_mode = "3d"` draws on a phone (PDD §9.3;
 * P63 · TASK-063; the hall, the crowd and the bout, TASK-302, PRD §12 q1505).
 *
 * `FaceOff` over the same controls the 2D arena uses (`RpsPickPanel` from
 * `@jeiger/ui-native`), so a pick is made with the same tiles, the same Commit
 * button and the same test ids whatever is drawn. The arena is hidden from the
 * accessibility tree: what VoiceOver and TalkBack get is the panel, the HUD
 * and one polite sentence describing the scene.
 *
 * Until TASK-302 the room was a React Three Fiber scene over `expo-gl`, which
 * no Android device ever drew (PRD §12 q441). It is now the website's own
 * arena in a web view. A device that cannot draw that either says so through
 * `onUnavailable`, which switches the screen to the 2D arena — the "low-end
 * devices fall back to 2D" half of PDD §9.3, as a fact the device reported.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import {
  newestCycle,
  type RpsClientMessage,
  type RpsHandKind,
  type RpsViewState,
  type ScenePose,
} from '@jeiger/contracts';
import {
  CountdownRing,
  RpsPickPanel,
  useTheme,
  type RpsFeedback,
  type RpsMessageComposer,
} from '@jeiger/ui-native';

import type { ArenaScene } from '@/lib/game/cosmetics';
import { FaceOff, type FaceOffStage } from '@/components/play/FaceOff';

export interface RpsArena3DProps {
  readonly state: RpsViewState;
  readonly pose: ScenePose;
  /** What the arena and each seat are painted with. */
  readonly scene: ArenaScene;
  readonly cycleSeconds: number;
  readonly now: number;
  readonly compose: RpsMessageComposer;
  readonly onMessage: (message: RpsClientMessage) => void;
  readonly emotes?: readonly { id: string; label: string }[];
  readonly onHaptic?: (feedback: RpsFeedback) => void;
  readonly onSound?: (feedback: RpsFeedback) => void;
  readonly onUnavailable: () => void;
  /** Told each stage of a round, so the screen can keep the score until it is seen. */
  readonly onStage?: (stage: FaceOffStage) => void;
  /** The polite sentence a screen reader gets in place of the scene. */
  readonly description: string;
  readonly testID?: string;
}

export function RpsArena3D({
  state,
  pose,
  scene,
  cycleSeconds,
  now,
  compose,
  onMessage,
  emotes,
  onHaptic,
  onSound,
  onUnavailable,
  onStage,
  description,
  testID,
}: RpsArena3DProps) {
  const theme = useTheme();
  // The tile this viewer is on, so their character becomes it. It stays on this
  // phone: only the Commit's hash is ever sent, and once sealed it is a fist.
  const [picked, setPicked] = useState<RpsHandKind | null>(null);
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
        <FaceOff
          pose={pose}
          skin={scene.skin}
          hands={scene.hands}
          result={newestCycle(state)}
          picked={state.phase === 'commit' && state.myCommit === 'none' ? picked : null}
          armed={
            (state.phase === 'commit' && state.myCommit === 'committed') || state.phase === 'reveal'
          }
          onStage={onStage}
          onUnavailable={onUnavailable}
          testID={`${testID ?? 'rps'}-face-off`}
        />

        {state.phase === 'commit' && remaining !== null ? (
          <CountdownRing
            total={cycleSeconds}
            remaining={remaining}
            size={theme.control.xl + theme.space[4]}
            stroke={4}
            label="to commit"
            announce="left to commit your pick"
            style={{ position: 'absolute', right: theme.space[3], top: theme.space[3] }}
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
          onPick={setPicked}
          tileSize={theme.control.xl + theme.space[4]}
          testID={testID}
        />
      </View>
    </View>
  );
}
