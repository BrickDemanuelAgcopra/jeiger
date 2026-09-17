/**
 * A player as P62's and P63's clients must play (P59, ADR-067).
 *
 * The order is the contract: seal the pick locally, **commit on the API** with
 * the player's own credential, then nudge the room; later **reveal on the API**,
 * then nudge again. The pick and the nonce never go to the room.
 *
 * `?game=<id>` is appended to every request, as `RPS_ROOM_ROUTING_PARAM` says,
 * so the same helper works behind the hashing ingress.
 */

import { randomBytes } from 'node:crypto';

import { Client, type Room } from '@colyseus/sdk';
import {
  RPS_NONCE_BYTES,
  RPS_ROOM_NAME,
  RPS_ROOM_ROUTING_PARAM,
  type RpsHandKind,
} from '@jeiger/contracts';
import { rpsCommitHash } from '@jeiger/contracts/crypto';

export interface PlayerOptions {
  readonly gameServerUrl: string;
  readonly apiUrl: string;
  readonly gameId: string;
  readonly userId: string;
  readonly token: string;
  /** Headers that authenticate this player on the API's player routes. */
  readonly authHeaders?: Readonly<Record<string, string>>;
}

export interface MoveResult {
  readonly status: number;
  readonly body: unknown;
}

export class Player {
  readonly client: Client;
  room: Room | undefined;
  private sealed: { pick: RpsHandKind; nonce: string } | undefined;

  constructor(readonly options: PlayerOptions) {
    this.client = new Client(options.gameServerUrl, {
      urlBuilder: (url) => {
        url.searchParams.set(RPS_ROOM_ROUTING_PARAM, options.gameId);
        return url.toString();
      },
    });
    this.client.http.authToken = options.token;
  }

  async join(): Promise<Room> {
    this.room = await this.client.joinOrCreate(RPS_ROOM_NAME, { gameId: this.options.gameId });
    // Tests drive reconnection explicitly, so the SDK's automatic retry is off.
    this.room.reconnection.enabled = false;
    return this.room;
  }

  /** The synced state, read loosely: the room's schema is decoded by reflection. */
  get state(): Record<string, unknown> {
    return (this.room?.state ?? {}) as Record<string, unknown>;
  }

  async commit(pick: RpsHandKind, cycleNo: number): Promise<MoveResult> {
    const nonce = randomBytes(RPS_NONCE_BYTES).toString('hex');
    this.sealed = { pick, nonce };
    const result = await this.post('commit', { commit: rpsCommitHash(pick, nonce) });
    if (result.status === 200) this.room?.send('commit', { cycleNo });
    return result;
  }

  async reveal(cycleNo: number): Promise<MoveResult> {
    if (this.sealed === undefined) throw new Error('commit first');
    const result = await this.post('reveal', this.sealed);
    if (result.status === 200) this.room?.send('reveal', { cycleNo });
    return result;
  }

  /** Reveal something other than what was sealed. */
  async forgeReveal(pick: RpsHandKind, cycleNo: number): Promise<MoveResult> {
    if (this.sealed === undefined) throw new Error('commit first');
    const result = await this.post('reveal', { pick, nonce: this.sealed.nonce });
    this.room?.send('reveal', { cycleNo });
    return result;
  }

  private async post(action: 'commit' | 'reveal', body: unknown): Promise<MoveResult> {
    const response = await fetch(
      `${this.options.apiUrl}/api/v1/games/${this.options.gameId}/${action}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...this.options.authHeaders },
        body: JSON.stringify(body),
      },
    );
    const text = await response.text();
    return {
      status: response.status,
      body: text === '' ? undefined : (JSON.parse(text) as unknown),
    };
  }
}

/** Resolve once `predicate` holds, polling — state patches arrive asynchronously. */
export async function eventually<T>(
  read: () => T,
  predicate: (value: T) => boolean,
  options: { timeoutMs?: number; intervalMs?: number; what?: string } = {},
): Promise<T> {
  const deadline = Date.now() + (options.timeoutMs ?? 5_000);
  for (;;) {
    const value = read();
    if (predicate(value)) return value;
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for ${options.what ?? 'condition'}: ${JSON.stringify(value)}`,
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- polling is the point
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 20));
  }
}
