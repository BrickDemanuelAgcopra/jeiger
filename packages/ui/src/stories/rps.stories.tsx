import type { Meta, StoryObj } from '@storybook/react-vite';
import { useCallback, useState } from 'react';
import type { RpsClientMessage } from '@jeiger/contracts';

import { Button } from '../components/button.js';
import { Card } from '../components/card.js';
import { Icon } from '../components/icon.js';
import { RPS_FIXTURES, RPS_HISTORY, RPS_NOW, type RpsFixtureName } from '../fixtures/rps.js';
import { ArenaFloor } from '../game/arena-floor.js';
import { CountdownRing } from '../game/countdown-ring.js';
import { MechGlyph } from '../game/mech-glyph.js';
import { RpsArena2D } from '../game/rps-arena-2d.js';
import { RpsChallengeCard } from '../game/rps-challenge-card.js';
import { RpsFallbackNotice } from '../game/rps-fallback-notice.js';
import { RpsHand } from '../game/rps-hand.js';
import { RpsHistoryRow } from '../game/rps-history-row.js';
import { RpsHud } from '../game/rps-hud.js';
import { RpsResultSheet } from '../game/rps-result-sheet.js';
import type { RpsMessageComposer } from '../game/messages.js';

/**
 * The Rock-Paper-Scissors game layer (PDD §9, feature map §13), every state of
 * it, driven by `RPS_FIXTURES`.
 *
 * Nothing here is connected to a room. These components render an
 * `RpsViewState` the server owns and emit an `RpsClientMessage`; the outcome,
 * the deadline and the cost-share split all arrive already decided.
 *
 * `packages/ui-native/src/stories/RpsStoryScreen.tsx` shows the same states on
 * iOS and Android, from the native copy of the same fixture set.
 */
const meta = {
  title: 'Game/Rock-Paper-Scissors',
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** `rps.cycle_minutes = 30` and `rps.reminders = [10, 1]` (PDD §21), passed in like the real ones. */
const CYCLE_SECONDS = 30 * 60;
const REMINDERS = [10, 1] as const;

const STORY_HASH = '0'.repeat(64);
const STORY_NONCE = 'a'.repeat(32);

/** Stands in for P62's `crypto.subtle` sealer. */
const compose: RpsMessageComposer = (intent) => {
  switch (intent.kind) {
    case 'commit':
      return { type: 'commit', hash: STORY_HASH };
    case 'reveal':
      return { type: 'reveal', pick: 'rock', nonce: STORY_NONCE };
    case 'emote':
      return { type: 'emote', emote: intent.emote };
  }
};

function Arena({ name }: { name: RpsFixtureName }) {
  const [sent, setSent] = useState<readonly RpsClientMessage[]>([]);
  const onMessage = useCallback((message: RpsClientMessage) => {
    setSent((current) => [...current, message]);
  }, []);

  return (
    <figure className="m-0 grid gap-2">
      <figcaption className="type-caption text-foreground-subtle">
        {`${name} · ${RPS_FIXTURES[name].phase}`}
      </figcaption>
      <div className="relative h-110 overflow-hidden rounded-card border border-border">
        <RpsArena2D
          state={RPS_FIXTURES[name]}
          compose={compose}
          onMessage={onMessage}
          cycleSeconds={CYCLE_SECONDS}
          now={RPS_NOW}
          className="absolute inset-0"
        />
        <RpsHud state={RPS_FIXTURES[name]} reminders={REMINDERS} />
      </div>
      <p className="type-mono text-foreground-muted">
        {sent.length === 0 ? 'nothing sent yet' : sent.map(describe).join(' · ')}
      </p>
    </figure>
  );
}

function describe(message: RpsClientMessage): string {
  switch (message.type) {
    case 'commit':
      return `commit ${message.hash.slice(0, 8)}…`;
    case 'reveal':
      return `reveal ${message.pick}`;
    case 'emote':
      return `emote ${message.emote}`;
  }
}

/* -------------------------------------------------------------------------
 * Pieces
 * ---------------------------------------------------------------------- */

export const Signals: Story = {
  render: () => (
    <div className="flex flex-wrap items-end gap-6">
      <MechGlyph kind="rock" />
      <MechGlyph kind="paper" />
      <MechGlyph kind="scissors" />
      <MechGlyph kind="rock" lit={false} />
    </div>
  ),
};

export const Tiles: Story = {
  render: () => (
    <div className="flex flex-wrap items-end gap-6">
      <RpsHand kind="rock" />
      <RpsHand kind="paper" selected />
      <RpsHand kind="scissors" locked />
      <RpsHand kind="rock" hidden label="their seal" />
    </div>
  ),
};

export const Clocks: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-8">
      <CountdownRing total={CYCLE_SECONDS} remaining={1523} label="to commit" />
      <CountdownRing total={CYCLE_SECONDS} remaining={60} label="to commit" />
      <CountdownRing total={3600} remaining={2710} tone="uv" label="grace period" />
    </div>
  ),
};

export const Floor: Story = {
  render: () => (
    <div className="flex flex-wrap gap-4">
      {(['ember', 'uv'] as const).map((tone) => (
        <div
          key={tone}
          className="relative h-40 w-80 overflow-hidden rounded-card border border-border bg-canvas"
        >
          <ArenaFloor tone={tone} />
        </div>
      ))}
    </div>
  ),
};

/* -------------------------------------------------------------------------
 * Screens — one per state of the inventory
 * ---------------------------------------------------------------------- */

export const Challenges: Story = {
  render: () => (
    <div className="grid max-w-160 gap-3">
      {(['challengeSent', 'waitingForOpponent'] as const).map((name) => (
        <RpsChallengeCard
          key={name}
          state={RPS_FIXTURES[name]}
          now={RPS_NOW}
          action={
            <Button size="sm" iconRight={<Icon name="arrow-right" />}>
              Enter the arena
            </Button>
          }
        />
      ))}
    </div>
  ),
};

export const WaitingRoom: Story = { render: () => <Arena name="waitingForOpponent" /> };
export const CycleOpen: Story = { render: () => <Arena name="cycleOpen" /> };
export const CycleClosing: Story = { render: () => <Arena name="cycleClosing" /> };
export const Committed: Story = { render: () => <Arena name="committedWaiting" /> };
export const OpponentReconnecting: Story = { render: () => <Arena name="opponentReconnecting" /> };
export const RevealPending: Story = { render: () => <Arena name="revealPending" /> };
export const Revealed: Story = { render: () => <Arena name="revealed" /> };

function ResultStory({ name }: { name: RpsFixtureName }) {
  // Open from a trigger rather than mounted open: the sheet is a modal dialog,
  // and a story that skipped the trigger would never exercise the focus trap.
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>{`Show ${name}`}</Button>
      <RpsResultSheet
        state={RPS_FIXTURES[name]}
        open={open}
        onOpenChange={setOpen}
        actions={
          <Button fullWidth iconLeft={<Icon name="calendar" />}>
            Open the event
          </Button>
        }
        shareSlot={
          <Button variant="ghost" fullWidth iconLeft={<Icon name="share-2" />}>
            Share the clash
          </Button>
        }
      />
    </>
  );
}

export const CycleResult: Story = { render: () => <ResultStory name="cycleResult" /> };
export const CycleForfeit: Story = { render: () => <ResultStory name="cycleForfeit" /> };
export const CycleDoubleNoPick: Story = { render: () => <ResultStory name="cycleDoubleNoPick" /> };
export const MatchWon: Story = { render: () => <ResultStory name="matchWon" /> };
export const MatchLost: Story = { render: () => <ResultStory name="matchLost" /> };

export const Interruptions: Story = {
  render: () => (
    <div className="grid max-w-160 gap-4">
      {(['outageGrace', 'fiftyFiftyFallback', 'cancelled', 'expired'] as const).map((name) => (
        <RpsFallbackNotice
          key={name}
          state={RPS_FIXTURES[name]}
          now={RPS_NOW}
          actions={
            <Button variant="secondary" fullWidth>
              Open the event
            </Button>
          }
        />
      ))}
    </div>
  ),
};

export const History: Story = {
  render: () => (
    <Card className="max-w-160 gap-0 overflow-hidden p-0">
      {RPS_HISTORY.map((entry) => (
        <RpsHistoryRow key={entry.when} state={entry.state} when={entry.when} />
      ))}
    </Card>
  ),
};
