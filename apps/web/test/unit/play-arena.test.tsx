/**
 * `PlayArena` — the client half of `/play/:gameId` (P62 · TASK-062).
 *
 * Driven with a fake room and a fake `fetch`. What is asserted is the shape
 * of the app's own decisions: which arena is drawn and why, that a commit is
 * an API call carrying only a hash and then a nudge carrying only a cycle
 * number, and that the reveal is answered once when the room asks. Every
 * outcome shown comes from a message the fake room sends, never from a pick.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CosmeticItem, GameView, RpsClientMessage } from '@jeiger/contracts';
import { RpsCommitHashSchema } from '@jeiger/contracts';
import { verifyRpsReveal } from '@jeiger/contracts/crypto';

import messages from '../../messages/en.json';
import { forgetAllSealed, recallSealed } from '@/lib/game/nonce-store';
import { mutedPreference } from '@/lib/game/sound';
import type { RoomClientLike, RoomLike } from '@/components/play/use-rps-room';
import type { ArenaPresentation } from '@/lib/game/view-state';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));

const { PlayArena, prefer2dPreference } = await import('@/components/play/play-arena');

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
    rules: { renderMode: '3d', reminders: [10, 1], outageGraceMinutes: 60 },
    ...overrides,
  };
}

const PRESENTATION: ArenaPresentation = {
  seat: 'challenger',
  me: { name: 'Ava' },
  opponent: { name: 'Ravi' },
  eventTitle: 'Ramen',
};

interface Call {
  url: string;
  body: unknown;
}

function fakeFetch(calls: Call[], answer: (url: string) => Response) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    return answer(url);
  });
}

const ok = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

function setReducedMotion(matches: boolean): void {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('reduce') ? matches : false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

function renderArena(
  room: FakeRoom,
  options: {
    game?: GameView;
    catalogue?: readonly CosmeticItem[] | null;
    emoteIds?: readonly string[] | null;
  } = {},
) {
  const client: RoomClientLike = { http: {}, joinOrCreate: async () => room };
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PlayArena
        game={options.game ?? game()}
        presentation={PRESENTATION}
        roomToken="jwt"
        colyseusUrl="ws://game.test:2567"
        now={Date.parse('2026-09-17T10:01:00.000Z')}
        createClient={async () => client}
        retryDelaysMs={[1]}
        soundboard={{ play: () => undefined }}
        catalogue={options.catalogue ?? null}
        emoteIds={options.emoteIds ?? null}
      />
    </NextIntlClientProvider>,
  );
}

describe('PlayArena — which arena', () => {
  beforeEach(() => {
    window.localStorage.clear();
    forgetAllSealed();
    setReducedMotion(false);
    prefer2dPreference.write(false);
    mutedPreference.write(false);
  });
  afterEach(() => vi.restoreAllMocks());

  it('draws the 2D arena under prefers-reduced-motion, with no canvas', async () => {
    setReducedMotion(true);
    const room = new FakeRoom();
    renderArena(room);
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-render-mode', '2d'),
    );
    expect(document.querySelector('[data-slot="rps-arena-2d"]')).not.toBeNull();
    expect(document.querySelector('canvas')).toBeNull();
    expect(screen.queryByTestId('rps-render-toggle')).toBeNull();
  });

  it('draws the 2D arena when rps.render_mode says so', async () => {
    const room = new FakeRoom();
    renderArena(room, {
      game: game({ rules: { renderMode: '2d', reminders: [], outageGraceMinutes: 60 } }),
    });
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-render-mode', '2d'),
    );
    expect(document.querySelector('canvas')).toBeNull();
  });

  it('falls back to 2D when the device has no WebGL 2 (jsdom has none)', async () => {
    const room = new FakeRoom();
    renderArena(room);
    // The first render tries the canvas; `createScene` finds no context and says so.
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-render-mode', '2d'),
    );
    expect(document.querySelector('[data-slot="rps-arena-2d"]')).not.toBeNull();
  });

  it('honours the viewer’s 2D preference as a preference, remembered per browser', async () => {
    prefer2dPreference.write(true);
    const room = new FakeRoom();
    renderArena(room);
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-render-mode', '2d'),
    );
    expect(window.localStorage.getItem('jeiger.rps.prefer_2d')).toBe('true');
  });
});

describe('PlayArena — a move', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    forgetAllSealed();
    setReducedMotion(true);
    prefer2dPreference.write(false);
    mutedPreference.write(false);
  });
  afterEach(() => vi.restoreAllMocks());

  it('commits a hash to the API, then nudges the room with the cycle number, holding the seal', async () => {
    const calls: Call[] = [];
    vi.stubGlobal(
      'fetch',
      fakeFetch(calls, () => ok({ cycleNo: 1, bothCommitted: false })),
    );
    const room = new FakeRoom();
    renderArena(room);
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-room-status', 'connected'),
    );
    act(() => room.patch(snapshot()));

    fireEvent.click(await screen.findByRole('radio', { name: 'Pick paper' }));
    fireEvent.click(screen.getByRole('button', { name: /Commit paper/ }));

    await waitFor(() =>
      expect(room.sent).toStrictEqual([{ type: 'commit', payload: { cycleNo: 1 } }]),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`/api/games/${GAME}/commit`);
    const body = calls[0]?.body as { commit: string };
    expect(Object.keys(body)).toStrictEqual(['commit']);
    expect(RpsCommitHashSchema.safeParse(body.commit).success).toBe(true);

    const sealed = recallSealed(GAME, 1);
    expect(sealed?.pick).toBe('paper');
    expect(verifyRpsReveal({ commit: body.commit, pick: 'paper', nonce: sealed!.nonce })).toBe(
      true,
    );
  });

  it('shows a refused commit as an alert and forgets the seal', async () => {
    const calls: Call[] = [];
    vi.stubGlobal(
      'fetch',
      fakeFetch(
        calls,
        () =>
          new Response(
            JSON.stringify({ code: 'window_closed', message: 'The window has closed.' }),
            {
              status: 409,
            },
          ),
      ),
    );
    const room = new FakeRoom();
    renderArena(room);
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-room-status', 'connected'),
    );
    act(() => room.patch(snapshot()));

    fireEvent.click(await screen.findByRole('radio', { name: 'Pick rock' }));
    fireEvent.click(screen.getByRole('button', { name: /Commit rock/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The window has closed.');
    expect(room.sent).toStrictEqual([]);
    expect(recallSealed(GAME, 1)).toBeUndefined();
  });

  it('reveals once, on its own, when the room asks — and nudges', async () => {
    const calls: Call[] = [];
    vi.stubGlobal(
      'fetch',
      fakeFetch(calls, (url) =>
        url.endsWith('/commit')
          ? ok({ cycleNo: 1, bothCommitted: true })
          : ok({ cycleNo: 1, resolved: true }),
      ),
    );
    const room = new FakeRoom();
    renderArena(room);
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-room-status', 'connected'),
    );
    act(() => room.patch(snapshot()));

    fireEvent.click(await screen.findByRole('radio', { name: 'Pick scissors' }));
    fireEvent.click(screen.getByRole('button', { name: /Commit scissors/ }));
    await waitFor(() => expect(room.sent).toHaveLength(1));

    // The room re-read the API: both seats committed, so it asks for reveals.
    act(() =>
      room.patch(
        snapshot({
          phase: 'reveal',
          challenger: { ...SEAT, committed: true },
          challengee: { ...SEAT, committed: true },
        }),
      ),
    );
    await waitFor(() => expect(room.sent).toHaveLength(2));
    expect(room.sent[1]).toStrictEqual({ type: 'reveal', payload: { cycleNo: 1 } });
    const reveal = calls.find((call) => call.url.endsWith('/reveal'));
    expect(reveal?.body).toMatchObject({ pick: 'scissors' });
    expect(recallSealed(GAME, 1)).toBeUndefined();

    // Asked again with the same phase, it does not reveal twice.
    act(() =>
      room.patch(
        snapshot({
          phase: 'reveal',
          challenger: { ...SEAT, committed: true, revealed: true },
          challengee: { ...SEAT, committed: true },
        }),
      ),
    );
    expect(calls.filter((call) => call.url.endsWith('/reveal'))).toHaveLength(1);
  });

  it('announces a resolved cycle from the room’s message, with the outcome the room named', async () => {
    const room = new FakeRoom();
    renderArena(room);
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-room-status', 'connected'),
    );
    act(() => room.patch(snapshot()));
    act(() =>
      room.message('cycle_resolved', {
        cycleNo: 1,
        challengerPick: 'paper',
        challengeePick: 'rock',
        kind: 'played',
        reason: 'played',
        winner: 'challenger',
        resolvedAt: '2026-09-17T10:05:00.000Z',
      }),
    );
    expect(await screen.findByRole('dialog')).toHaveTextContent('Paper covers rock.');
    expect(screen.getByRole('dialog')).toHaveTextContent('cycle to you');

    fireEvent.click(screen.getByTestId('rps-next-cycle'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('ends the match on match_decided and names who pays (RPS-5)', async () => {
    const room = new FakeRoom();
    renderArena(room);
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-room-status', 'connected'),
    );
    act(() => room.patch(snapshot()));
    act(() => room.message('match_decided', { winner: 'challengee', forfeitedBy: null }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('You lost the match.');
    expect(screen.getByRole('dialog')).toHaveTextContent('100%');
  });

  it('opens the result sheet at once for a game the API already says is decided', async () => {
    const room = new FakeRoom();
    renderArena(room, {
      game: game({ state: 'Finished', outcome: 'win', currentCycle: undefined }),
    });
    expect(await screen.findByRole('dialog')).toHaveTextContent('Ravi lost the match.');
    expect(screen.getByRole('dialog')).toHaveTextContent('0%');
  });

  it('shows an opponent’s emote by id and ignores one it does not know', async () => {
    const room = new FakeRoom();
    renderArena(room);
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-room-status', 'connected'),
    );
    act(() => room.message('emote', { seat: 'challengee', emote: 'wave' }));
    expect(await screen.findByTestId('rps-emote')).toHaveTextContent('Ravi sent Wave');
    act(() => room.message('emote', { seat: 'challengee', emote: 'call me on 555 0100' }));
    expect(screen.getAllByTestId('rps-emote')).toHaveLength(1);
  });

  it('sends an emote to the room as an id when the viewer picks one', async () => {
    const room = new FakeRoom();
    renderArena(room);
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-room-status', 'connected'),
    );
    act(() => room.patch(snapshot()));
    fireEvent.click(await screen.findByRole('button', { name: 'Send GG' }));
    await waitFor(() =>
      expect(room.sent).toStrictEqual([{ type: 'emote', payload: { emote: 'gg' } }]),
    );
    const message: RpsClientMessage = { type: 'emote', emote: 'gg' };
    expect(message.emote).toBe('gg');
  });

  it('offers the viewer’s own emotes from the catalogue, and shows one an opponent owns (P102c)', async () => {
    const room = new FakeRoom();
    const party: CosmeticItem = {
      sku: 'party',
      kind: 'emote',
      name: 'Party',
      assets: { glyph: '🎉' },
    };
    renderArena(room, { catalogue: [party], emoteIds: ['wave', 'party'] });
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-room-status', 'connected'),
    );
    act(() => room.patch(snapshot()));
    expect(await screen.findByRole('button', { name: 'Send Party' })).toBeInTheDocument();
    // A default the viewer's list does not name is not offered.
    expect(screen.queryByRole('button', { name: 'Send GG' })).toBeNull();
    act(() => room.message('emote', { seat: 'challengee', emote: 'party' }));
    expect(await screen.findByTestId('rps-emote')).toHaveTextContent('Ravi sent Party');
  });

  it('draws both badges and plays the winner’s victory animation at the end (P102c)', async () => {
    // Motion allowed; jsdom has no WebGL 2, so this is still the 2D arena.
    setReducedMotion(false);
    const room = new FakeRoom();
    const crown: CosmeticItem = {
      sku: 'crown',
      kind: 'badge',
      name: 'Crown',
      assets: { glyph: '👑' },
    };
    const { container } = renderArena(room, { catalogue: [crown] });
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-room-status', 'connected'),
    );
    act(() =>
      room.patch(
        snapshot({
          challengee: { ...SEAT, badge: 'crown', victoryAnimation: 'fireworks' },
        }),
      ),
    );
    expect(await screen.findByText(', badge: Crown')).toBeInTheDocument();
    expect(container.querySelector('[data-slot="rps-victory"]')).toBeNull();

    act(() =>
      room.patch(
        snapshot({
          gameState: 'Finished',
          winner: 'challengee',
          challengee: { ...SEAT, badge: 'crown', victoryAnimation: 'fireworks' },
        }),
      ),
    );
    await waitFor(() =>
      expect(container.querySelector('[data-slot="rps-victory"]')).toHaveAttribute(
        'data-animation',
        'fireworks',
      ),
    );
  });

  it('plays no victory animation under reduced motion', async () => {
    setReducedMotion(true);
    const room = new FakeRoom();
    const { container } = renderArena(room);
    await waitFor(() =>
      expect(screen.getByTestId('play-arena')).toHaveAttribute('data-room-status', 'connected'),
    );
    act(() =>
      room.patch(
        snapshot({
          gameState: 'Finished',
          winner: 'challenger',
          challenger: { ...SEAT, victoryAnimation: 'confetti' },
        }),
      ),
    );
    act(() => room.message('match_decided', { winner: 'challenger', forfeitedBy: null }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(container.querySelector('[data-slot="rps-victory"]')).toBeNull();
  });
});
