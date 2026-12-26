/**
 * The face-off's seats (TASK-154, PRD §12 q1251): every pose a seat can be in,
 * and the rule the whole arena rests on — no pick is drawn before the room
 * makes it public.
 */

import { describe, expect, it } from 'vitest';

import {
  PhoneArenaEventSchema,
  seatView,
  seatsForResult,
  toldScores,
  type HandPose,
  type RpsCycleResult,
} from '../src/index.js';

const pose = (over: Partial<HandPose>): HandPose => ({
  kind: null,
  sealed: false,
  shown: false,
  lit: 'none',
  ...over,
});

describe('seatView', () => {
  it('draws nothing known as a smiling fist', () => {
    expect(seatView(pose({}), false)).toEqual({ act: 'idle', kind: 'rock', mood: 'idle' });
  });

  it('draws my own unsealed pick as itself', () => {
    expect(seatView(pose({ kind: 'scissors' }), false)).toMatchObject({ kind: 'scissors' });
  });

  it('hides a sealed pick behind a fist with its eyes shut', () => {
    for (const kind of ['paper', 'scissors', null] as const) {
      expect(seatView(pose({ kind, sealed: true }), false)).toEqual({
        act: 'sealed',
        kind: 'rock',
        mood: 'asleep',
      });
    }
  });

  it('pumps a fist during the pump, whatever is known', () => {
    expect(seatView(pose({ kind: 'paper', shown: true, lit: 'win' }), true)).toEqual({
      act: 'pump',
      kind: 'rock',
      mood: 'idle',
    });
  });

  it('shows the sign after the pump: the winner laughing, the loser dizzy', () => {
    expect(seatView(pose({ kind: 'paper', shown: true, lit: 'win' }), false)).toEqual({
      act: 'win',
      kind: 'paper',
      mood: 'happy',
    });
    expect(seatView(pose({ kind: 'rock', shown: true, lit: 'loss' }), false)).toEqual({
      act: 'lose',
      kind: 'rock',
      mood: 'dizzy',
    });
  });

  it('shows both signs on a draw, both pleased', () => {
    expect(seatView(pose({ kind: 'scissors', shown: true }), false)).toEqual({
      act: 'draw',
      kind: 'scissors',
      mood: 'happy',
    });
  });
});

const result = (over: Partial<RpsCycleResult>): RpsCycleResult => ({
  cycleNo: 1,
  myPick: 'rock',
  opponentPick: 'scissors',
  outcome: 'win',
  reason: 'played',
  ...over,
});

describe('seatsForResult', () => {
  it('shows both signs, the winner laughing and the loser dizzy, by the server’s outcome', () => {
    expect(seatsForResult(result({}))).toEqual({
      me: { act: 'win', kind: 'rock', mood: 'happy' },
      opponent: { act: 'lose', kind: 'scissors', mood: 'dizzy' },
    });
    expect(
      seatsForResult(result({ myPick: 'paper', opponentPick: 'scissors', outcome: 'loss' })),
    ).toEqual({
      me: { act: 'lose', kind: 'paper', mood: 'dizzy' },
      opponent: { act: 'win', kind: 'scissors', mood: 'happy' },
    });
  });

  it('shows a draw with both pleased', () => {
    const draw = seatsForResult(result({ opponentPick: 'rock', outcome: 'draw' }));
    expect(draw.me.act).toBe('draw');
    expect(draw.opponent).toEqual({ act: 'draw', kind: 'rock', mood: 'happy' });
  });

  it('draws a seat that forfeited (no pick) as a fist', () => {
    const forfeit = seatsForResult(result({ opponentPick: null, reason: 'forfeit' }));
    expect(forfeit.opponent).toEqual({ act: 'lose', kind: 'rock', mood: 'dizzy' });
  });
});

describe('toldScores', () => {
  const won = {
    cycleNo: 2,
    myPick: 'paper',
    opponentPick: 'rock',
    outcome: 'win',
    reason: 'played',
  } as const;
  const state = { scores: { me: 2, opponent: 1 }, cycles: [won] };

  it('leaves the newest point off until its cycle has been told', () => {
    expect(toldScores(state, 1)).toEqual({ me: 1, opponent: 1 });
    expect(toldScores({ ...state, cycles: [{ ...won, outcome: 'loss' }] }, 1)).toEqual({
      me: 2,
      opponent: 0,
    });
    expect(toldScores(state, 2)).toEqual({ me: 2, opponent: 1 });
  });

  it('holds nothing back on a draw, or before any cycle', () => {
    expect(toldScores({ ...state, cycles: [{ ...won, outcome: 'draw' }] }, 1)).toEqual(
      state.scores,
    );
    expect(toldScores({ scores: state.scores, cycles: [] }, 0)).toEqual(state.scores);
  });
});

describe('PhoneArenaEventSchema', () => {
  it('takes the two things the page may say and nothing else', () => {
    expect(PhoneArenaEventSchema.safeParse({ type: 'ready' }).success).toBe(true);
    expect(PhoneArenaEventSchema.safeParse({ type: 'win' }).success).toBe(false);
    expect(PhoneArenaEventSchema.safeParse({ type: 'ready', url: 'x' }).success).toBe(false);
  });
});
