'use client';

import type { RpsClientMessage, RpsHandKind, RpsViewState } from '@jeiger/contracts';
import { RPS_HANDS } from '@jeiger/contracts';
import { useEffect, useId, useRef, useState } from 'react';
import { cn } from '../lib/cn.js';
import { Button } from '../components/button.js';
import { Icon } from '../components/icon.js';
import { RpsHand } from './rps-hand.js';
import { useRpsSender, type RpsMessageComposer } from './messages.js';

export type RpsFeedback = 'select' | 'commit' | 'reveal';

export interface RpsPickPanelProps extends Omit<React.ComponentProps<'div'>, 'onSelect'> {
  state: RpsViewState;
  /** Turns an intent into a room message. See `messages.ts` — this package holds no crypto. */
  compose: RpsMessageComposer;
  onMessage: (message: RpsClientMessage) => void;
  /** Cosmetic emotes to offer, if any. The catalogue itself is P102's (PDD §9.4). */
  emotes?: readonly { id: string; label: string }[];
  /** Sound and haptic hooks. Props, so this package causes no side effects. */
  onSound?: (feedback: RpsFeedback) => void;
  onHaptic?: (feedback: RpsFeedback) => void;
  /**
   * Told which tile is chosen, so an arena can draw it. The viewer's own
   * screen only: nothing is sent until Commit, and then only its hash.
   */
  onPick?: (pick: RpsHandKind | null) => void;
  /** The tile size. The 2D arena draws 100; a scene with its own hands can go smaller. */
  tileSize?: number;
}

/**
 * The controls a player moves with — the three tiles, Commit, Reveal and the
 * emote row (P62 · TASK-062).
 *
 * Extracted from `RpsArena2D` so that the 3D arena and the 2D one share **one**
 * set of controls: `rps.render_mode` (PDD §9.3) picks what is drawn behind
 * them, never how a pick is made. A canvas is not focusable and has no
 * accessible name, so the keyboard path (WCAG 2.1.1) and the screen-reader
 * path are this DOM in both modes, and a Playwright spec drives both arenas
 * through the same test ids.
 *
 * ## Keyboard
 *
 * The three tiles are one choice, so they are a `radiogroup` with roving
 * focus: Left/Up and Right/Down move between them and select as they go, Home
 * and End jump to the ends, and only the selected tile is in the tab order —
 * the ARIA radio-group pattern. Committing stays a separate button press,
 * because arrowing onto a hand must not be able to seal it.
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
  onSound,
  onHaptic,
  onPick,
  tileSize = TILE,
  className,
  ...props
}: RpsPickPanelProps) {
  const [pick, setPick] = useState<RpsHandKind | null>(null);
  const { send, pending, error } = useRpsSender(compose, onMessage);
  // Unique per panel: two panels on one page sharing a radio `name` would be
  // one group, and picking in either would clear the other.
  const groupName = `rps-pick-${useId()}`;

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
    onSound?.('select');
    onHaptic?.('select');
  };

  const commit = () => {
    if (!pick) return;
    onSound?.('commit');
    onHaptic?.('commit');
    send({ kind: 'commit', pick });
  };

  const reveal = () => {
    onSound?.('reveal');
    onHaptic?.('reveal');
    send({ kind: 'reveal' });
  };

  return (
    <div
      data-slot="rps-pick-panel"
      className={cn('flex flex-col items-center gap-3', className)}
      {...props}
    >
      {state.phase === 'commit' ? (
        <>
          <fieldset className="m-0 flex gap-3 border-0 p-0">
            <legend className="sr-only">Pick your signal</legend>
            {RPS_HANDS.map((hand, index) => (
              <RpsHand
                key={hand}
                kind={hand}
                order={index}
                size={tileSize}
                selected={pick === hand}
                passedOver={pick !== null && pick !== hand}
                locked={committed}
                onSelect={choose}
                name={groupName}
                data-testid={`rps-tile-${hand}`}
              />
            ))}
          </fieldset>
          <Button
            size="xl"
            fullWidth
            disabled={!pick || committed}
            loading={pending}
            iconLeft={<Icon name="lock" />}
            onClick={commit}
          >
            {committed ? 'Committed' : pick ? `Commit ${pick}` : 'Pick a signal'}
          </Button>
          <p className="type-label text-foreground-subtle">hashed on your device · no take-backs</p>
        </>
      ) : null}

      {state.phase === 'reveal' ? (
        state.myCommit === 'revealed' ? (
          <p className="type-label text-foreground-subtle">
            waiting for the room to verify both seals
          </p>
        ) : (
          <>
            <Button
              size="xl"
              fullWidth
              variant="uv"
              loading={pending}
              iconLeft={<Icon name="eye" />}
              onClick={reveal}
            >
              Reveal mine
            </Button>
            <p className="type-label text-foreground-subtle">
              both seals verified · nobody can change a pick now
            </p>
          </>
        )
      ) : null}

      {error ? (
        <p role="alert" className="type-body-sm text-danger" data-testid="rps-send-error">
          {error.message}
        </p>
      ) : null}

      {emotes && emotes.length > 0 ? (
        <div className="flex gap-2">
          {emotes.map((emote) => (
            <Button
              key={emote.id}
              size="sm"
              variant="ghost"
              aria-label={`Send ${emote.label}`}
              onClick={() => send({ kind: 'emote', emote: emote.id })}
            >
              {emote.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The tile size the design draws for a pick grid of three. */
const TILE = 100;
