/**
 * `useRpsRoom` — the Colyseus client as a view (P63 · TASK-063; ADR-067), the
 * phone twin of `apps/web/test/unit/use-rps-room.test.tsx`.
 *
 * Driven with a fake SDK: what is asserted is the contract the room expects
 * (the room name, `{ gameId }`, the token on `http.authToken`, the nudge
 * payloads), what the hook does with what comes back (a parsed snapshot,
 * the connection status), and that a closed room is joined again with a
 * fresh token.
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';
import { RPS_ROOM_NAME } from '@jeiger/contracts';

import { useRpsRoom, type RoomClientLike, type RoomLike } from '@/components/play/use-rps-room';

// The real SDK is never constructed here; the import is stood in for so the
// test does not load a WebSocket transport it will not use.
jest.mock('@colyseus/sdk', () => ({ Client: jest.fn() }));

const GAME = '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11';
const URL = 'ws://game.test:2567';

const SNAPSHOT = {
  gameId: GAME,
  gameState: 'InProgress',
  phase: 'commit',
  cycleNo: 1,
  bestOf: 3,
  opensAt: '2026-09-17T10:00:00.000Z',
  closesAt: '2026-09-17T10:30:00.000Z',
  challengerScore: 0,
  challengeeScore: 0,
  challenger: { connected: true, committed: false, revealed: false, arenaSkin: 'default' },
  challengee: { connected: false, committed: false, revealed: false, arenaSkin: 'default' },
  cycles: [],
  winner: '',
  forfeitedBy: '',
  fallbackReason: '',
  syncedAt: '',
};

class FakeRoom implements RoomLike {
  state: unknown = { toJSON: () => SNAPSHOT };
  reconnectionToken = 'room:token';
  reconnection = { enabled: false };
  sent: { type: string; payload: unknown }[] = [];
  left: boolean[] = [];
  private stateHandlers: ((state: unknown) => void)[] = [];
  private messageHandlers: ((type: string | number, payload: unknown) => void)[] = [];
  private leaveHandlers: ((code: number) => void)[] = [];
  private dropHandlers: ((code: number, reason?: string) => void)[] = [];
  private reconnectHandlers: (() => void)[] = [];

  onStateChange(callback: (state: unknown) => void): void {
    this.stateHandlers.push(callback);
  }
  onMessage(_type: '*', callback: (type: string | number, payload: unknown) => void): () => void {
    this.messageHandlers.push(callback);
    return () => undefined;
  }
  onLeave(callback: (code: number) => void): void {
    this.leaveHandlers.push(callback);
  }
  onDrop(callback: (code: number, reason?: string) => void): void {
    this.dropHandlers.push(callback);
  }
  onReconnect(callback: () => void): void {
    this.reconnectHandlers.push(callback);
  }
  send(type: string, payload?: unknown): void {
    this.sent.push({ type, payload });
  }
  async leave(consented = true): Promise<number> {
    this.left.push(consented);
    return 4000;
  }

  patch(state: unknown): void {
    for (const handler of this.stateHandlers) handler(state);
  }
  message(type: string, payload: unknown): void {
    for (const handler of this.messageHandlers) handler(type, payload);
  }
  drop(): void {
    for (const handler of this.dropHandlers) handler(1006);
  }
  back(): void {
    for (const handler of this.reconnectHandlers) handler();
  }
  close(code: number): void {
    for (const handler of this.leaveHandlers) handler(code);
  }
}

class FakeClient implements RoomClientLike {
  http: { authToken?: string } = {};
  joins: { name: string; options: Record<string, unknown>; token: string | undefined }[] = [];
  constructor(
    readonly room: FakeRoom,
    private readonly refuse = false,
  ) {}
  async joinOrCreate(name: string, options: Record<string, unknown>): Promise<RoomLike> {
    this.joins.push({ name, options, token: this.http.authToken });
    if (this.refuse) throw new Error('Not a seat in this game.');
    return this.room;
  }
}

describe('useRpsRoom', () => {
  it('joins the rps room by game id with the token as the SDK bearer', async () => {
    const room = new FakeRoom();
    const client = new FakeClient(room);
    const created: string[] = [];
    const { result } = await renderHook(() =>
      useRpsRoom({
        gameId: GAME,
        url: URL,
        initialToken: 'jwt-1',
        refreshToken: async () => 'jwt-2',
        createClient: async (url, gameId) => {
          created.push(`${url}?game=${gameId}`);
          return client;
        },
      }),
    );

    await waitFor(() => expect(result.current.status).toBe('connected'));
    expect(created).toStrictEqual([`${URL}?game=${GAME}`]);
    expect(client.joins).toStrictEqual([
      { name: RPS_ROOM_NAME, options: { gameId: GAME }, token: 'jwt-1' },
    ]);
    expect(room.reconnection.enabled).toBe(true);
  });

  it('parses each state patch into a snapshot and drops one it does not recognise', async () => {
    const room = new FakeRoom();
    const client = new FakeClient(room);
    const { result } = await renderHook(() =>
      useRpsRoom({
        gameId: GAME,
        url: URL,
        initialToken: 'jwt-1',
        refreshToken: async () => null,
        createClient: async () => client,
      }),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));

    await act(async () => room.patch({ toJSON: () => SNAPSHOT }));
    expect(result.current.snapshot?.winner).toBeNull();
    expect(result.current.snapshot?.cycleNo).toBe(1);

    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await act(async () => room.patch({ toJSON: () => ({ ...SNAPSHOT, winner: 'me' }) }));
    expect(result.current.snapshot?.cycleNo).toBe(1);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('nudges with a cycle number and nothing else; an emote is an id', async () => {
    const room = new FakeRoom();
    const client = new FakeClient(room);
    const { result } = await renderHook(() =>
      useRpsRoom({
        gameId: GAME,
        url: URL,
        initialToken: 'jwt-1',
        refreshToken: async () => null,
        createClient: async () => client,
      }),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));

    await act(async () => {
      result.current.nudge('commit', 2);
      result.current.nudge('reveal', 2);
      result.current.emote('wave');
    });
    expect(room.sent).toStrictEqual([
      { type: 'commit', payload: { cycleNo: 2 } },
      { type: 'reveal', payload: { cycleNo: 2 } },
      { type: 'emote', payload: { emote: 'wave' } },
    ]);
  });

  it('relays room messages and reflects a drop and a return in the status', async () => {
    const room = new FakeRoom();
    const client = new FakeClient(room);
    const seen: [string, unknown][] = [];
    const { result } = await renderHook(() =>
      useRpsRoom({
        gameId: GAME,
        url: URL,
        initialToken: 'jwt-1',
        refreshToken: async () => null,
        createClient: async () => client,
        onMessage: (type, payload) => seen.push([type, payload]),
      }),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));

    await act(async () => room.message('emote', { seat: 'challengee', emote: 'gg' }));
    expect(seen).toStrictEqual([['emote', { seat: 'challengee', emote: 'gg' }]]);

    await act(async () => room.drop());
    expect(result.current.status).toBe('reconnecting');
    await act(async () => room.back());
    expect(result.current.status).toBe('connected');
  });

  it('joins again with a fresh token when the room closes without consent', async () => {
    const first = new FakeRoom();
    const second = new FakeRoom();
    const clients = [new FakeClient(first), new FakeClient(second)];
    let created = 0;
    const refreshToken = jest.fn(async () => 'jwt-fresh');
    const { result } = await renderHook(() =>
      useRpsRoom({
        gameId: GAME,
        url: URL,
        initialToken: 'jwt-1',
        refreshToken,
        createClient: async () => clients[created++]!,
        retryDelaysMs: [1],
      }),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));

    // The close is unconsented, so the hook asks for a fresh token and joins
    // again after the (instant) backoff; the status passes through
    // `unavailable` too quickly to observe with a 1 ms delay.
    await act(async () => first.close(1006));
    await waitFor(() => expect(clients[1]!.joins).toHaveLength(1));
    expect(refreshToken).toHaveBeenCalledTimes(1);
    expect(clients[1]!.joins[0]?.token).toBe('jwt-fresh');
    await waitFor(() => expect(result.current.status).toBe('connected'));
  });

  it('retries a refused join, and leaves the room with consent on unmount', async () => {
    const room = new FakeRoom();
    const refusing = new FakeClient(room, true);
    const accepting = new FakeClient(room);
    let created = 0;
    const { result, unmount } = await renderHook(() =>
      useRpsRoom({
        gameId: GAME,
        url: URL,
        initialToken: 'jwt-1',
        refreshToken: async () => 'jwt-2',
        createClient: async () => (created++ === 0 ? refusing : accepting),
        retryDelaysMs: [1],
      }),
    );
    // The refusal is retried after the (instant) backoff with a fresh token.
    await waitFor(() => expect(result.current?.status).toBe('connected'));
    expect(refusing.joins).toHaveLength(1);
    expect(accepting.joins[0]?.token).toBe('jwt-2');

    await unmount();
    expect(room.left).toStrictEqual([true]);
  });
});
