import type { RpsClientMessage, RpsHandKind, RpsViewState } from '@jeiger/contracts';
import { RPS_HANDS } from '@jeiger/contracts';
import { useEffect, useRef, useState } from 'react';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Button } from '../core/Button';
import { Icon } from '../core/Icon';
import { RpsHand } from './RpsHand';
import { useRpsSender, type RpsMessageComposer } from './messages';

export type RpsFeedback = 'select' | 'commit' | 'reveal';

export interface RpsPickPanelProps {
  state: RpsViewState;
  /** Turns an intent into a room message. See `messages.ts` — this package holds no crypto. */
  compose: RpsMessageComposer;
  onMessage: (message: RpsClientMessage) => void;
  /** Cosmetic emotes to offer, if any. The catalogue itself is P102's (PDD §9.4). */
  emotes?: readonly { id: string; label: string }[];
  /** Haptic and sound hooks. Props, so this package causes no side effects. */
  onHaptic?: (feedback: RpsFeedback) => void;
  onSound?: (feedback: RpsFeedback) => void;
  /**
   * Told which tile this player is on before they commit, `null` when a new
   * cycle clears it, so an arena can draw it. Local intent: never sent on.
   */
  onPick?: (pick: RpsHandKind | null) => void;
  /** The tile size. The 2D arena draws 100; a scene with its own hands can go smaller. */
  tileSize?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * The controls a player moves with — the three tiles, Commit, Reveal and the
 * emote row (P63 · TASK-063, the native twin of `packages/ui`'s panel).
 *
 * Extracted from `RpsArena2D` so that the 3D arena and the 2D one share **one**
 * set of controls: `rps.render_mode` (PDD §9.3) picks what is drawn behind
 * them, never how a pick is made. A GL view is not focusable and has no
 * accessible name, so the screen-reader path and the Detox test ids are this
 * tree in both modes.
 *
 * ## It decides nothing
 *
 * Selecting a tile is local intent. The commitment is a hash the caller
 * composes, the reveal is verified by the server against that hash, and the
 * outcome arrives on `lastCycleResult`. There is no beats-table in this file.
 *
 * A composer that refuses is shown, not swallowed: a commit that silently
 * failed would leave the player believing they had picked, and a missed
 * window forfeits the cycle (`RPS-3`).
 */
export function RpsPickPanel({
  state,
  compose,
  onMessage,
  emotes,
  onHaptic,
  onSound,
  onPick,
  tileSize = TILE,
  style,
  testID,
}: RpsPickPanelProps) {
  const theme = useTheme();
  const [pick, setPick] = useState<RpsHandKind | null>(null);
  const { send, pending, error } = useRpsSender(compose, onMessage);

  // Scoped to the caller's `testID`, because a story shows several arenas at
  // once and duplicate ids make every query in it ambiguous.
  const id = (suffix: string) => `${testID ?? 'rps'}-${suffix}`;

  // A new cycle clears the local intent. Without this, cycle 3 would open with
  // cycle 2's tile still highlighted and a Commit button that looks pre-armed.
  const cycle = state.cycleNo;
  const lastCycle = useRef(cycle);
  useEffect(() => {
    if (lastCycle.current !== cycle) {
      lastCycle.current = cycle;
      setPick(null);
    }
  }, [cycle]);

  const tellPick = useRef(onPick);
  useEffect(() => {
    tellPick.current = onPick;
  });
  useEffect(() => {
    tellPick.current?.(pick);
  }, [pick]);

  const committed = state.myCommit !== 'none';

  const choose = (hand: RpsHandKind) => {
    setPick(hand);
    onHaptic?.('select');
    onSound?.('select');
  };

  const commit = () => {
    if (!pick) return;
    onHaptic?.('commit');
    onSound?.('commit');
    send({ kind: 'commit', pick });
  };

  const reveal = () => {
    onHaptic?.('reveal');
    onSound?.('reveal');
    send({ kind: 'reveal' });
  };

  return (
    <View testID={testID} style={[{ gap: theme.space[3] }, style]}>
      {state.phase === 'commit' ? (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel="Your signal"
          style={{ flexDirection: 'row', gap: theme.space[3], justifyContent: 'center' }}
        >
          {RPS_HANDS.map((hand) => (
            <RpsHand
              key={hand}
              kind={hand}
              size={tileSize}
              selected={pick === hand}
              locked={committed}
              dozing={pick !== null && pick !== hand}
              onSelect={choose}
              testID={id(`tile-${hand}`)}
            />
          ))}
        </View>
      ) : null}

      <View style={{ gap: theme.space[2] }}>
        {state.phase === 'commit' ? (
          <>
            <Button
              size="xl"
              fullWidth
              disabled={!pick || committed}
              loading={pending}
              iconLeft={<Icon name="lock" size={18} />}
              onPress={commit}
              testID={id('commit')}
            >
              {committed ? 'Committed' : pick ? `Commit ${pick}` : 'Pick a signal'}
            </Button>
            <Caption>hashed on your device · no take-backs</Caption>
          </>
        ) : null}

        {state.phase === 'reveal' ? (
          state.myCommit === 'revealed' ? (
            <Caption>waiting for the room to verify both seals</Caption>
          ) : (
            <>
              <Button
                size="xl"
                fullWidth
                variant="uv"
                loading={pending}
                iconLeft={<Icon name="eye" size={18} />}
                onPress={reveal}
                testID={id('reveal')}
              >
                Reveal mine
              </Button>
              <Caption>both seals verified · nobody can change a pick now</Caption>
            </>
          )
        ) : null}

        {error !== null ? (
          <Text
            accessibilityLiveRegion="assertive"
            accessibilityRole="alert"
            testID={id('send-error')}
            style={{ ...theme.type.bodySm, color: theme.colors.danger, textAlign: 'center' }}
          >
            {error.message}
          </Text>
        ) : null}

        {emotes && emotes.length > 0 ? (
          <View style={{ flexDirection: 'row', gap: theme.space[2], justifyContent: 'center' }}>
            {emotes.map((emote) => (
              <Button
                key={emote.id}
                size="sm"
                variant="ghost"
                onPress={() => send({ kind: 'emote', emote: emote.id })}
                accessibilityLabel={`Send ${emote.label}`}
                testID={id(`emote-${emote.id}`)}
              >
                {emote.label}
              </Button>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** The tile size the 2D arena draws — a pick grid of three. */
const TILE = 100;

function Caption({ children }: { children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <Text
      style={{ ...theme.type.label, color: theme.colors.foregroundSubtle, textAlign: 'center' }}
    >
      {children}
    </Text>
  );
}
