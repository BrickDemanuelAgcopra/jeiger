/**
 * `poseFor` — the scene as a table, without a WebGL context (P62 · TASK-062).
 */

import { describe, expect, it } from 'vitest';
import { RPS_FIXTURES, RPS_NOW } from '@jeiger/ui/fixtures/rps';
import { cosmeticsLookup, type CosmeticItem } from '@jeiger/contracts';

import { DEFAULT_GLOW } from '@/lib/game/cosmetics';
import { poseFor as posed } from '@/lib/game/scene-pose';

const EMBER: CosmeticItem = {
  sku: 'ember',
  kind: 'skin',
  name: 'Ember',
  assets: { glow: '#ff3d5a' },
};
const TYCHO: CosmeticItem = {
  sku: 'tycho',
  kind: 'arena_theme',
  name: 'Tycho',
  assets: { floor: '#070d14', grid: '#173042', accent: '#a78bfa' },
};
const PHOBOS: CosmeticItem = {
  sku: 'phobos',
  kind: 'arena_theme',
  name: 'Phobos',
  assets: { floor: '#140b0b', grid: '#3d1f1f', accent: '#f59e0b' },
};
const LOOKUP = cosmeticsLookup([EMBER, TYCHO, PHOBOS]);
const poseFor = (
  ...args: [Parameters<typeof posed>[0], number, number, Parameters<typeof posed>[3]]
) => posed(...args, LOOKUP);

const CYCLE_SECONDS = 30 * 60;

describe('poseFor', () => {
  it('waiting: two idle fists, the ring full in the accent colour, no clock', () => {
    const pose = poseFor(RPS_FIXTURES.waitingForOpponent, CYCLE_SECONDS, RPS_NOW, null);
    expect(pose.mood).toBe('waiting');
    expect(pose.me).toStrictEqual({ kind: null, sealed: false, shown: false, lit: 'none' });
    expect(pose.opponent).toStrictEqual(pose.me);
    expect(pose.ring).toBeNull();
  });

  it('commit: the ring is the fraction of the server’s window left, from `now`', () => {
    const open = RPS_FIXTURES.cycleOpen;
    const pose = poseFor(open, CYCLE_SECONDS, RPS_NOW, 'paper');
    expect(pose.mood).toBe('commit');
    expect(pose.ring).toBeGreaterThan(0);
    expect(pose.ring).toBeLessThanOrEqual(1);
    expect(pose.me).toStrictEqual({ kind: 'paper', sealed: false, shown: false, lit: 'none' });

    const later = poseFor(open, CYCLE_SECONDS, Date.parse(open.closesAt ?? '') + 1, 'paper');
    expect(later.ring).toBe(0);
    expect(later.urgent).toBe(true);
  });

  it('commit: a sealed pick is a seal, and the opponent’s seal is the room’s word', () => {
    const pose = poseFor(RPS_FIXTURES.committedWaiting, CYCLE_SECONDS, RPS_NOW, 'rock');
    expect(pose.me.sealed).toBe(true);
    expect(pose.me.shown).toBe(false);
    expect(pose.opponent.sealed).toBe(RPS_FIXTURES.committedWaiting.opponentCommitted);
  });

  it('reveal: both sealed; mine shown only once revealed and held by this tab', () => {
    const pending = poseFor(RPS_FIXTURES.revealPending, CYCLE_SECONDS, RPS_NOW, 'rock');
    expect(pending.mood).toBe('reveal');
    expect(pending.me.sealed).toBe(true);
    expect(pending.opponent.sealed).toBe(true);
    expect(pending.opponent.shown).toBe(false);

    const revealed = poseFor(RPS_FIXTURES.revealed, CYCLE_SECONDS, RPS_NOW, 'rock');
    expect(revealed.me.shown).toBe(true);
    expect(revealed.me.kind).toBe('rock');
    const revealedElsewhere = poseFor(RPS_FIXTURES.revealed, CYCLE_SECONDS, RPS_NOW, null);
    expect(revealedElsewhere.me.shown).toBe(false);
  });

  it('cycle_result: the lit hand is the outcome’s, never a comparison of picks', () => {
    const won = poseFor(RPS_FIXTURES.cycleResult, CYCLE_SECONDS, RPS_NOW, null);
    expect(won.mood).toBe('result');
    const outcome = RPS_FIXTURES.cycleResult.lastCycleResult?.outcome;
    expect(won.me.lit).toBe(outcome === 'win' ? 'win' : outcome === 'loss' ? 'loss' : 'none');
    expect(won.opponent.lit).toBe(outcome === 'win' ? 'loss' : outcome === 'loss' ? 'win' : 'none');
    expect(won.me.shown).toBe(true);
    expect(won.me.kind).toBe(RPS_FIXTURES.cycleResult.lastCycleResult?.myPick ?? null);
  });

  it('cycle_result: a forfeit shows only the hand that was played', () => {
    const pose = poseFor(RPS_FIXTURES.cycleForfeit, CYCLE_SECONDS, RPS_NOW, null);
    const result = RPS_FIXTURES.cycleForfeit.lastCycleResult;
    expect(pose.opponent.shown).toBe(result?.opponentPick != null);
    expect(pose.me.shown).toBe(result?.myPick != null);
  });

  it('match_result: the final outcome lights the hands and the mood is over', () => {
    const lost = poseFor(RPS_FIXTURES.matchLost, CYCLE_SECONDS, RPS_NOW, null);
    expect(lost.mood).toBe('over');
    expect(lost.me.lit).toBe('loss');
    expect(lost.opponent.lit).toBe('win');
    const won = poseFor(RPS_FIXTURES.matchWon, CYCLE_SECONDS, RPS_NOW, null);
    expect(won.me.lit).toBe('win');
  });

  it('carries the skin palette for the state’s arena', () => {
    const pose = poseFor(RPS_FIXTURES.cycleOpen, CYCLE_SECONDS, RPS_NOW, null);
    expect(pose.skin.id).toBe(RPS_FIXTURES.cycleOpen.skins.arena);
  });

  it('paints the catalogue’s arena, the viewer’s glow on the ring and each seat’s on its hand (P102c)', () => {
    const state = {
      ...RPS_FIXTURES.cycleOpen,
      skins: { arena: 'tycho', glow: { me: null, opponent: 'ember' } },
    };
    const pose = poseFor(state, CYCLE_SECONDS, RPS_NOW, null);
    expect(pose.skin).toStrictEqual({
      id: 'tycho',
      floor: '#070d14',
      grid: '#173042',
      accent: '#a78bfa',
      glow: DEFAULT_GLOW,
    });
    expect(pose.hands).toStrictEqual({ me: DEFAULT_GLOW, opponent: '#ff3d5a' });

    const mine = poseFor(
      { ...state, skins: { arena: 'tycho', glow: { me: 'ember', opponent: null } } },
      CYCLE_SECONDS,
      RPS_NOW,
      null,
    );
    expect(mine.skin.glow).toBe('#ff3d5a');
    expect(mine.hands).toStrictEqual({ me: '#ff3d5a', opponent: DEFAULT_GLOW });
  });

  it('draws the default night arena and glow for SKUs no catalogue knows', () => {
    const pose = posed(
      {
        ...RPS_FIXTURES.cycleOpen,
        skins: { arena: 'retired', glow: { me: 'gone', opponent: 'gone' } },
      },
      CYCLE_SECONDS,
      RPS_NOW,
      null,
      cosmeticsLookup(),
    );
    expect(pose.skin.id).toBe('default');
    expect(pose.skin.floor).toBe('#0f1117');
    expect(pose.hands).toStrictEqual({ me: DEFAULT_GLOW, opponent: DEFAULT_GLOW });
  });
});
