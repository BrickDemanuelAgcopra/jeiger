/**
 * `PlayArena` — the live half of `/play/:gameId` (P63 · TASK-063).
 *
 * Driven with a fake room and the game routes stood in for. What is asserted
 * is the shape of the app's own decisions: which arena is drawn and why, that
 * a commit is an API call carrying only a hash and then a nudge carrying only
 * a cycle number, that the reveal is answered once when the room asks with
 * the pair the hash was made of, and that a refusal is shown. Every outcome
 * shown comes from a message the fake room sends, never from a pick.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ArenaPresentation, CosmeticItem, GameView } from '@jeiger/contracts';
import { RpsCommitHashSchema } from '@jeiger/contracts';
import { verifyRpsReveal } from '@jeiger/contracts/crypto';
import { ThemeProvider } from '@jeiger/ui-native';

import type { RoomClientLike, RoomLike } from '@/components/play/use-rps-room';
import { ApiError } from '@/lib/api/http';
import { forgetAllSealed, recallSealed } from '@/lib/game/nonce-store';
import type { Feedback, SoundCue } from '@/lib/game/feedback';

/* ------------------------------------------------------------- the stand-ins */

const mockGames = { commitPick: jest.fn(), revealPick: jest.fn(), roomToken: jest.fn() };
jest.mock('@/lib/api/games', () => ({
  commitPick: (...args: unknown[]) => mockGames.commitPick(...args),
  revealPick: (...args: unknown[]) => mockGames.revealPick(...args),
  roomToken: (...args: unknown[]) => mockGames.roomToken(...args),
}));

const mockKeychain = new Map<string, string>();
jest.mock('@/lib/session/secure-store', () => ({
  loadSealedPick: async (g: string, c: number) => mockKeychain.get(`${g}:${String(c)}`) ?? null,
  saveSealedPick: async (g: string, c: number, json: string) => {
    mockKeychain.set(`${g}:${String(c)}`, json);
  },
  forgetSealedPick: async (g: string, c: number) => {
    mockKeychain.delete(`${g}:${String(c)}`);
  },
  // PRD §12 q458: the room seat's reconnection token; none held in these tests.
  loadRoomSeat: async () => null,
  saveRoomSeat: async () => undefined,
  forgetRoomSeat: async () => undefined,
  loadPreference: async () => null,
  savePreference: async () => undefined,
}));

jest.mock('expo-crypto', () => {
  const nodeCrypto = require('node:crypto') as typeof import('node:crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    CryptoEncoding: { HEX: 'hex' },
    digestStringAsync: async (_algorithm: string, data: string) =>
      nodeCrypto.createHash('sha256').update(data, 'utf8').digest('hex'),
    getRandomBytes: (count: number) => new Uint8Array(nodeCrypto.randomBytes(count)),
  };
});
jest.mock('expo-haptics', () => ({
  selectionAsync: async () => undefined,
  impactAsync: async () => undefined,
  notificationAsync: async () => undefined,
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-audio', () => ({
  createAudioPlayer: () => ({
    play: () => undefined,
    seekTo: async () => undefined,
    remove: () => undefined,
  }),
  setAudioModeAsync: async () => undefined,
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn() } }));
jest.mock('@colyseus/sdk', () => ({ Client: jest.fn() }));

const { ROUND_HOLD_MS } =
  require('@/components/play/FaceOff') as typeof import('@/components/play/FaceOff');
const { PlayArena } =
  require('@/components/play/PlayArena') as typeof import('@/components/play/PlayArena');

/* ------------------------------------------------------------- the fixtures */

const GAME = '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11';
const EVENT = '5f2d0a44-8a3b-4c61-b2b7-9e6f4c3d2a10';
const SEAT = { connected: true, committed: false, revealed: false, arenaSkin: 'default' };

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    gameId: GAME,
    gameState: 'InProgress',
    phase: 'commit',
    cycleNo: 1,
    bestOf: 3,
    opensAt: '2026-09-17T10:00:00.000Z',
    closesAt: '2026-09-17T10:30:00.000Z',
    challengerScore: 0,
    challengeeScore: 0,
    challenger: { ...SEAT },
    challengee: { ...SEAT },
    cycles: [],
    winner: '',
    forfeitedBy: '',
    fallbackReason: '',
    syncedAt: '2026-09-17T10:00:01.000Z',
    ...overrides,
  };
}

class FakeRoom implements RoomLike {
  state: unknown = {};
  reconnectionToken = 'r:t';
  reconnection = { enabled: false };
  sent: { type: string; payload: unknown }[] = [];
  private stateHandlers: ((state: unknown) => void)[] = [];
  private messageHandlers: ((type: string | number, payload: unknown) => void)[] = [];
  onStateChange(cb: (state: unknown) => void): void {
    this.stateHandlers.push(cb);
  }
  onMessage(_t: '*', cb: (type: string | number, payload: unknown) => void): () => void {
    this.messageHandlers.push(cb);
    return () => undefined;
  }
  onLeave(): void {}
  onDrop(): void {}
  onReconnect(): void {}
  send(type: string, payload?: unknown): void {
    this.sent.push({ type, payload });
  }
  async leave(): Promise<number> {
    return 4000;
  }
  patch(state: unknown): void {
    for (const h of this.stateHandlers) h({ toJSON: () => state });
  }
  message(type: string, payload: unknown): void {
    for (const h of this.messageHandlers) h(type, payload);
  }
}

class FakeClient implements RoomClientLike {
  http: { authToken?: string } = {};
  constructor(readonly room: FakeRoom) {}
  async joinOrCreate(): Promise<RoomLike> {
    return this.room;
  }
  async reconnect(): Promise<RoomLike> {
    throw new Error('reconnection token invalid or expired.');
  }
}

function game(overrides: Partial<GameView> = {}): GameView {
  return {
    id: GAME,
    eventId: EVENT,
    state: 'InProgress',
    seat: 'challenger',
    bestOf: 3,
    myScore: 0,
    opponentScore: 0,
    currentCycle: {
      cycleNo: 1,
      opensAt: '2026-09-17T10:00:00.000Z',
      closesAt: '2026-09-17T10:30:00.000Z',
      committed: false,
      revealed: false,
    },
    rules: { renderMode: '2d', reminders: [10, 1], outageGraceMinutes: 60 },
    ...overrides,
  };
}

const PRESENTATION: ArenaPresentation = {
  seat: 'challenger',
  me: { name: 'Ava' },
  opponent: { name: 'Ravi' },
  eventTitle: 'Ramen',
};

function fakeFeedback(): Feedback & { cues: SoundCue[] } {
  const cues: SoundCue[] = [];
  return {
    cues,
    cue: (cue) => {
      cues.push(cue);
    },
    dispose: () => undefined,
  };
}

async function arena(
  overrides: Partial<GameView> = {},
  room = new FakeRoom(),
  cosmetics: { catalogue?: readonly CosmeticItem[]; emoteIds?: readonly string[] } = {},
) {
  const feedback = fakeFeedback();
  const view = await render(
    <ThemeProvider initial="dark">
      <PlayArena
        game={game(overrides)}
        presentation={PRESENTATION}
        roomToken="jwt-1"
        colyseusUrl="ws://game.test"
        now={Date.parse('2026-09-17T10:05:00.000Z')}
        onRefresh={() => undefined}
        createClient={async () => new FakeClient(room)}
        retryDelaysMs={[1]}
        feedback={feedback}
        catalogue={cosmetics.catalogue ?? null}
        emoteIds={cosmetics.emoteIds ?? null}
      />
    </ThemeProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('rps-room-connected')).toBeTruthy());
  return { view, room, feedback };
}

const CYCLE_1 = {
  cycleNo: 1,
  challengerPick: 'rock',
  challengeePick: 'scissors',
  kind: 'played',
  reason: 'played',
  winner: 'challenger',
  resolvedAt: '2026-09-17T10:06:00.000Z',
};

/* ------------------------------------------------------------- the tests */

describe('PlayArena', () => {
  beforeEach(() => {
    forgetAllSealed();
    mockKeychain.clear();
    mockGames.commitPick.mockReset();
    mockGames.revealPick.mockReset();
    mockGames.roomToken.mockReset();
    mockGames.commitPick.mockResolvedValue({ cycleNo: 1, bothCommitted: false });
    mockGames.revealPick.mockResolvedValue({ cycleNo: 1, resolved: false });
  });

  it('draws the 2D arena when the rule says so, with no arena page', async () => {
    await arena({ rules: { renderMode: '2d', reminders: [10, 1], outageGraceMinutes: 60 } });
    expect(screen.getByTestId('rps-mode-2d')).toBeTruthy();
    expect(screen.queryByTestId('rps-face-off-page', { includeHiddenElements: true })).toBeNull();
    expect(screen.getByTestId('rps-tile-rock')).toBeTruthy();
  });

  it('draws the 3D arena when the rule says so, over the same pick controls', async () => {
    await arena({ rules: { renderMode: '3d', reminders: [10, 1], outageGraceMinutes: 60 } });
    expect(screen.getByTestId('rps-mode-3d')).toBeTruthy();
    // The arena is hidden from the accessibility tree on purpose (it has none of its own).
    expect(screen.getByTestId('rps-face-off-page', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('rps-tile-rock')).toBeTruthy();
    expect(screen.getByTestId('rps-commit')).toBeTruthy();
  });

  it('keeps the result, its sound and its point back until the fight is over (q1505)', async () => {
    const { room, feedback } = await arena({
      rules: { renderMode: '3d', reminders: [10, 1], outageGraceMinutes: 60 },
    });
    jest.useFakeTimers();
    try {
      await act(async () => {
        room.patch(snapshot({ challengerScore: 1, cycles: [CYCLE_1] }));
        room.message('cycle_resolved', CYCLE_1);
      });
      expect(screen.queryByText('Rock crushes scissors.')).toBeNull();
      expect(feedback.cues).not.toContain('win');
      expect(screen.getByLabelText(/You 0, Ravi 0\./u)).toBeTruthy();

      await act(async () => {
        jest.advanceTimersByTime(ROUND_HOLD_MS);
      });
      expect(screen.getByText('Rock crushes scissors.')).toBeTruthy();
      expect(feedback.cues).toContain('win');
    } finally {
      jest.useRealTimers();
    }
  });

  it('commits a hash on the API, nudges the room with the cycle, and holds the pair to reveal', async () => {
    const { room } = await arena();
    await fireEvent.press(screen.getByTestId('rps-tile-rock'));
    await fireEvent.press(screen.getByTestId('rps-commit'));

    await waitFor(() => expect(mockGames.commitPick).toHaveBeenCalledTimes(1));
    const [gameId, hash] = mockGames.commitPick.mock.calls[0] as [string, string];
    expect(gameId).toBe(GAME);
    expect(RpsCommitHashSchema.safeParse(hash).success).toBe(true);
    await waitFor(() =>
      expect(room.sent).toContainEqual({ type: 'commit', payload: { cycleNo: 1 } }),
    );
    // The room saw a hash and a cycle number; the pair stayed on the device.
    const sealed = recallSealed(GAME, 1);
    expect(sealed?.pick).toBe('rock');
    expect(verifyRpsReveal({ commit: hash, pick: 'rock', nonce: sealed?.nonce ?? '' })).toBe(true);
    expect(mockKeychain.size).toBe(1);

    /* --- the room asks for reveals: answered once, with the pair ------------ */
    await act(async () =>
      room.patch(
        snapshot({
          phase: 'reveal',
          challenger: { ...SEAT, committed: true },
          challengee: { ...SEAT, committed: true },
        }),
      ),
    );
    await waitFor(() => expect(mockGames.revealPick).toHaveBeenCalledTimes(1));
    expect(mockGames.revealPick).toHaveBeenCalledWith(GAME, 'rock', sealed?.nonce);
    await waitFor(() =>
      expect(room.sent).toContainEqual({ type: 'reveal', payload: { cycleNo: 1 } }),
    );
    await waitFor(() => expect(recallSealed(GAME, 1)).toBeUndefined());
  });

  it('shows the room’s resolution and then who pays, in the server’s words', async () => {
    const { room, feedback } = await arena();
    await act(async () => room.message('cycle_resolved', CYCLE_1));
    await waitFor(() => expect(screen.getByText('Rock crushes scissors.')).toBeTruthy());
    expect(feedback.cues).toContain('win');

    await fireEvent.press(screen.getByTestId('rps-next-cycle'));
    await act(async () => {
      room.patch(
        snapshot({
          gameState: 'Finished',
          phase: 'resolved',
          cycleNo: 2,
          challengerScore: 2,
          winner: 'challenger',
          cycles: [CYCLE_1, { ...CYCLE_1, cycleNo: 2 }],
        }),
      );
      room.message('match_decided', { winner: 'challenger', forfeitedBy: null });
    });
    await waitFor(() => expect(screen.getByText('Ravi lost the match.')).toBeTruthy());
    expect(
      screen.getByText(
        'Ravi decides whether to pay for Ramen. Nothing is charged until they confirm.',
      ),
    ).toBeTruthy();
  });

  it('shows a refused commit in the panel and forgets the seal', async () => {
    mockGames.commitPick.mockRejectedValue(
      new ApiError(409, { code: 'conflict', message: 'The window has closed.', fieldErrors: [] }),
    );
    const { room } = await arena();
    await fireEvent.press(screen.getByTestId('rps-tile-paper'));
    await fireEvent.press(screen.getByTestId('rps-commit'));
    await waitFor(() => expect(screen.getByTestId('rps-send-error')).toBeTruthy());
    expect(screen.getByText('The window has closed.')).toBeTruthy();
    expect(recallSealed(GAME, 1)).toBeUndefined();
    expect(mockKeychain.size).toBe(0);
    expect(room.sent).toStrictEqual([]);
  });

  it('offers the viewer’s own emotes and plays the winner’s victory animation (P102c)', async () => {
    const party: CosmeticItem = {
      sku: 'party',
      kind: 'emote',
      name: 'Party',
      assets: { glyph: '🎉' },
    };
    const { room } = await arena({}, new FakeRoom(), {
      catalogue: [party],
      emoteIds: ['party', 'wave'],
    });
    await act(async () => room.message('emote', { seat: 'challengee', emote: 'party' }));
    await waitFor(() => expect(screen.getByText(/Ravi: Party/u)).toBeTruthy());
    expect(screen.queryByTestId('rps-victory', { includeHiddenElements: true })).toBeNull();

    await act(async () => {
      room.patch(
        snapshot({
          gameState: 'Finished',
          phase: 'resolved',
          winner: 'challengee',
          challengee: { ...SEAT, victoryAnimation: 'shockwave' },
        }),
      );
    });
    await waitFor(() =>
      expect(screen.getByTestId('rps-victory', { includeHiddenElements: true })).toBeTruthy(),
    );
  });

  it('relays an opponent’s emote by id and ignores one it does not know', async () => {
    const { room } = await arena();
    await act(async () => room.message('emote', { seat: 'challengee', emote: 'gg' }));
    await waitFor(() => expect(screen.getByTestId('rps-emote')).toBeTruthy());
    expect(screen.getByText(/Ravi: GG/u)).toBeTruthy();

    await act(async () => room.message('emote', { seat: 'challengee', emote: 'taunt_2099' }));
    expect(screen.getByText(/Ravi: GG/u)).toBeTruthy();
  });

  it('draws a terminal notice for a fallback and cancels nothing on its own', async () => {
    const { room } = await arena();
    await act(async () =>
      room.patch(
        snapshot({
          gameState: 'Fallback',
          fallbackReason: 'server_outage',
          opensAt: '',
          closesAt: '',
        }),
      ),
    );
    await waitFor(() => expect(screen.getByText('We suggest a fifty-fifty split.')).toBeTruthy());
    expect(screen.queryByTestId('rps-tile-rock')).toBeNull();
  });
});
