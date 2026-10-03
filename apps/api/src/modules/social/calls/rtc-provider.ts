/**
 * Relay credentials for calls (`SOC-3`; feature map §19 "RTC provider", §36
 * "RTC"; TASK-104a · ADR-155).
 *
 * A one-to-one call is peer-to-peer WebRTC, so what a provider supplies is
 * **TURN**: a relay both people connect through, which is also what keeps
 * their addresses from each other (`calls.relay_only`). Each adapter answers
 * the same thing — a list of `RTCIceServer`s with short-lived credentials —
 * and `calls.rtc_provider` chooses one. `none` ships, and a provider whose
 * secret is not deployed resolves **unavailable rather than broken**, the
 * `messaging.gif_provider` posture.
 *
 * ## The three contracts, as verified (2026-10-03)
 *
 * - **`turn`** — the TURN REST shared-secret scheme coturn implements as
 *   `use-auth-secret` / `static-auth-secret`: the username is
 *   `<unix expiry>:<anything>` and the password is
 *   `base64(HMAC-SHA1(secret, username))`; the server recomputes it and
 *   refuses an expired username. No network call.
 * - **`cloudflare`** — `POST https://rtc.live.cloudflare.com/v1/turn/keys/{key id}/credentials/generate-ice-servers`,
 *   `Authorization: Bearer <api token>`, JSON `{ ttl }` → **201**
 *   `{ iceServers: [{ urls, username?, credential? }] }` (developers.cloudflare.com
 *   "Generate credentials"). Cloudflare warns that its alternate port 53 is
 *   blocked by browsers, so those addresses are dropped.
 * - **`twilio`** — Network Traversal Service:
 *   `POST https://api.twilio.com/2010-04-01/Accounts/{Sid}/Tokens.json`, Basic
 *   auth, form `Ttl` (≤ 86 400) → `{ ice_servers: [{ urls, username?, credential? }], ttl, … }`
 *   (twilio.com/docs/stun-turn/api).
 *
 * Vendor answers are parsed non-strictly — a vendor adds fields — and every
 * address is re-checked against `IceUrlSchema`, so a vendor bug cannot hand a
 * client an `http:` URL. A secret is never logged, and neither is a URL that
 * carries one.
 */

import { createHmac } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  IceUrlSchema,
  RTC_CREDENTIAL_TTL_MAX_SECONDS,
  type IceServer,
  type RtcProvider,
} from '@jeiger/contracts';
import { z } from 'zod';

import { EnvService } from '../../../env/env.service.js';
import { ConfigStore } from '../../config/config-store.service.js';

/** A provider round trip is part of somebody's "Call" press; it is bounded like one. */
export const RTC_PROVIDER_TIMEOUT_MS = 4_000;

export class RtcUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RtcUnavailableError';
  }
}

/** What an adapter is asked for. */
export interface RtcIssueInput {
  /** The account the credentials are for; the `turn` adapter keys an opaque name on it. */
  readonly userId: string;
  readonly ttlSeconds: number;
  /** `calls.turn.urls` — the `turn` adapter's own addresses; the vendors ignore it. */
  readonly turnUrls: readonly string[];
}

export interface RtcAdapter {
  readonly name: Exclude<RtcProvider, 'none'>;
  /** Whether the secret (and, for `turn`, an address) is deployed. */
  configured(turnUrls: readonly string[]): boolean;
  issue(input: RtcIssueInput): Promise<IceServer[]>;
}

/** A test's `fetch`; production uses the global one. */
export const RTC_FETCH = Symbol.for('jeiger:social:rtc-fetch');

/** `fetch`'s shape, narrowed to what the adapters call. */
export type RtcFetch = (
  url: string,
  init: {
    readonly method: 'POST';
    readonly signal: AbortSignal;
    readonly headers: Record<string, string>;
    readonly body: string;
  },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** A clock a test can pin. */
export const RTC_CLOCK = Symbol.for('jeiger:social:rtc-clock');
export type RtcClock = () => Date;

const VendorIceServerSchema = z.looseObject({
  urls: z.union([z.string(), z.array(z.string())]).optional(),
  /** Twilio's older entries carry `url` beside `urls`. */
  url: z.string().optional(),
  username: z.string().optional(),
  credential: z.string().optional(),
});

/**
 * Vendor `iceServers` → JEIGER `IceServer`s: every address re-checked,
 * port-53 alternates dropped, an entry left with no address dropped.
 */
export function iceServersFrom(raw: unknown): IceServer[] {
  const entries = z.array(z.unknown()).safeParse(raw);
  if (!entries.success) return [];
  const servers: IceServer[] = [];
  for (const entry of entries.data) {
    const parsed = VendorIceServerSchema.safeParse(entry);
    if (!parsed.success) continue;
    const { urls, url, username, credential } = parsed.data;
    const all = [...(Array.isArray(urls) ? urls : urls === undefined ? [] : [urls])];
    if (all.length === 0 && url !== undefined) all.push(url);
    const kept = [...new Set(all)]
      .filter((candidate) => IceUrlSchema.safeParse(candidate).success)
      .filter((candidate) => !/:53(\?|$)/u.test(candidate))
      .slice(0, 10);
    if (kept.length === 0) continue;
    servers.push({
      urls: kept,
      ...(username === undefined ? {} : { username: username.slice(0, 512) }),
      ...(credential === undefined ? {} : { credential: credential.slice(0, 512) }),
    });
  }
  return servers.slice(0, 10);
}

/**
 * The TURN REST shared-secret pair for one account.
 *
 * The name after the colon is an HMAC of the account id rather than the id, so
 * a TURN server's own log — which a third party may run — never carries a
 * JEIGER account id, while the same account still maps to the same name.
 */
export function turnRestCredential(
  secret: string,
  userId: string,
  expiresAt: Date,
): { username: string; credential: string } {
  const opaque = createHmac('sha256', secret)
    .update(`jeiger-turn:${userId}`)
    .digest('hex')
    .slice(0, 24);
  const username = `${String(Math.floor(expiresAt.getTime() / 1000))}:${opaque}`;
  const credential = createHmac('sha1', secret).update(username).digest('base64');
  return { username, credential };
}

@Injectable()
export class TurnRestAdapter implements RtcAdapter {
  readonly name = 'turn' as const;
  private readonly clock: RtcClock;

  constructor(
    private readonly env: EnvService,
    @Optional() @Inject(RTC_CLOCK) clock?: RtcClock,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  configured(turnUrls: readonly string[]): boolean {
    return this.secret() !== undefined && turnUrls.length > 0;
  }

  async issue(input: RtcIssueInput): Promise<IceServer[]> {
    const secret = this.secret();
    if (secret === undefined || input.turnUrls.length === 0) {
      throw new RtcUnavailableError('The TURN server is not configured.');
    }
    const expiresAt = new Date(this.clock().getTime() + input.ttlSeconds * 1000);
    const { username, credential } = turnRestCredential(secret, input.userId, expiresAt);
    return Promise.resolve([{ urls: [...input.turnUrls], username, credential }]);
  }

  private secret(): string | undefined {
    return this.env.optional('TURN_SHARED_SECRET') || undefined;
  }
}

/** The shared half of the two adapters that ask a vendor over HTTPS. */
abstract class VendorAdapter {
  protected readonly logger: Logger;
  protected readonly fetcher: RtcFetch;

  protected constructor(name: string, fetcher: RtcFetch | undefined) {
    this.logger = new Logger(name);
    this.fetcher = fetcher ?? (globalThis.fetch as unknown as RtcFetch);
  }

  protected async post(
    vendor: string,
    url: string,
    headers: Record<string, string>,
    body: string,
  ): Promise<unknown> {
    let response: Awaited<ReturnType<RtcFetch>>;
    try {
      response = await this.fetcher(url, {
        method: 'POST',
        signal: AbortSignal.timeout(RTC_PROVIDER_TIMEOUT_MS),
        headers: { accept: 'application/json', ...headers },
        body,
      });
    } catch (error) {
      this.logger.warn(`${vendor} unreachable: ${error instanceof Error ? error.name : 'unknown'}`);
      throw new RtcUnavailableError('The call relay did not answer.');
    }
    if (!response.ok) {
      this.logger.warn(`${vendor} answered ${String(response.status)}`);
      throw new RtcUnavailableError('The call relay refused the request.');
    }
    try {
      return await response.json();
    } catch {
      throw new RtcUnavailableError('The call relay answered something unreadable.');
    }
  }

  protected servers(vendor: string, raw: unknown): IceServer[] {
    const servers = iceServersFrom(raw);
    if (servers.length === 0) {
      this.logger.warn(`${vendor} answered no usable ICE server`);
      throw new RtcUnavailableError('The call relay answered no usable address.');
    }
    return servers;
  }
}

@Injectable()
export class CloudflareTurnAdapter extends VendorAdapter implements RtcAdapter {
  readonly name = 'cloudflare' as const;

  constructor(
    private readonly env: EnvService,
    @Optional() @Inject(RTC_FETCH) fetcher?: RtcFetch,
  ) {
    super(CloudflareTurnAdapter.name, fetcher);
  }

  configured(): boolean {
    return this.keys() !== undefined;
  }

  async issue(input: RtcIssueInput): Promise<IceServer[]> {
    const keys = this.keys();
    if (keys === undefined) throw new RtcUnavailableError('Cloudflare TURN is not configured.');
    const body = await this.post(
      'Cloudflare TURN',
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keys.keyId)}/credentials/generate-ice-servers`,
      { authorization: `Bearer ${keys.token}`, 'content-type': 'application/json' },
      JSON.stringify({ ttl: input.ttlSeconds }),
    );
    const parsed = z.looseObject({ iceServers: z.unknown() }).safeParse(body);
    return this.servers('Cloudflare TURN', parsed.success ? parsed.data.iceServers : undefined);
  }

  private keys(): { keyId: string; token: string } | undefined {
    const keyId = this.env.optional('CLOUDFLARE_TURN_KEY_ID');
    const token = this.env.optional('CLOUDFLARE_TURN_API_TOKEN');
    return keyId && token ? { keyId, token } : undefined;
  }
}

@Injectable()
export class TwilioTurnAdapter extends VendorAdapter implements RtcAdapter {
  readonly name = 'twilio' as const;

  constructor(
    private readonly env: EnvService,
    @Optional() @Inject(RTC_FETCH) fetcher?: RtcFetch,
  ) {
    super(TwilioTurnAdapter.name, fetcher);
  }

  configured(): boolean {
    return this.account() !== undefined;
  }

  async issue(input: RtcIssueInput): Promise<IceServer[]> {
    const account = this.account();
    if (account === undefined) throw new RtcUnavailableError('Twilio is not configured.');
    const ttl = Math.min(input.ttlSeconds, RTC_CREDENTIAL_TTL_MAX_SECONDS);
    const basic = Buffer.from(`${account.sid}:${account.token}`).toString('base64');
    const body = await this.post(
      'Twilio Network Traversal',
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(account.sid)}/Tokens.json`,
      { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
      new URLSearchParams({ Ttl: String(ttl) }).toString(),
    );
    const parsed = z.looseObject({ ice_servers: z.unknown() }).safeParse(body);
    return this.servers(
      'Twilio Network Traversal',
      parsed.success ? parsed.data.ice_servers : undefined,
    );
  }

  private account(): { sid: string; token: string } | undefined {
    const sid = this.env.optional('TWILIO_ACCOUNT_SID');
    const token = this.env.optional('TWILIO_AUTH_TOKEN');
    return sid && token ? { sid, token } : undefined;
  }
}

/** What a party is handed. */
export interface IssuedCredentials {
  readonly provider: Exclude<RtcProvider, 'none'>;
  readonly iceServers: IceServer[];
  readonly expiresAt: Date;
}

/** The chosen provider as the Super Admin reads it. */
export interface RtcProviderStatus {
  readonly name: RtcProvider;
  readonly configured: boolean;
  readonly ttlSeconds: number;
  readonly turnUrls: string[];
}

/**
 * `calls.rtc_provider` → the adapter, and the credentials it issues.
 *
 * The adapter list is fixed at construction — three classes, no registry a
 * module can extend — because which company relays a call is a deployment
 * decision, written as a config row, never a plug-in.
 */
@Injectable()
export class IceServerService {
  private readonly adapters: ReadonlyMap<RtcAdapter['name'], RtcAdapter>;
  private readonly clock: RtcClock;

  constructor(
    private readonly config: ConfigStore,
    turn: TurnRestAdapter,
    cloudflare: CloudflareTurnAdapter,
    twilio: TwilioTurnAdapter,
    @Optional() @Inject(RTC_CLOCK) clock?: RtcClock,
  ) {
    this.adapters = new Map<RtcAdapter['name'], RtcAdapter>([
      [turn.name, turn],
      [cloudflare.name, cloudflare],
      [twilio.name, twilio],
    ]);
    this.clock = clock ?? (() => new Date());
  }

  /** Whether calls can be connected at all right now — no credential is minted. */
  async available(): Promise<boolean> {
    return (await this.status()).configured;
  }

  async status(): Promise<RtcProviderStatus> {
    const [name, turn] = await Promise.all([
      this.config.get('calls.rtc_provider', {}),
      this.config.get('calls.turn', {}),
    ]);
    const adapter = name === 'none' ? undefined : this.adapters.get(name);
    return {
      name,
      configured: adapter?.configured(turn.urls) ?? false,
      ttlSeconds: turn.ttlSeconds,
      turnUrls: [...turn.urls],
    };
  }

  /** @throws {RtcUnavailableError} when no provider is chosen, configured or answering. */
  async issue(userId: string): Promise<IssuedCredentials> {
    const [name, turn] = await Promise.all([
      this.config.get('calls.rtc_provider', {}),
      this.config.get('calls.turn', {}),
    ]);
    const adapter = name === 'none' ? undefined : this.adapters.get(name);
    if (adapter === undefined || !adapter.configured(turn.urls)) {
      throw new RtcUnavailableError('Calls are not available right now.');
    }
    const issuedAt = this.clock();
    const iceServers = await adapter.issue({
      userId,
      ttlSeconds: turn.ttlSeconds,
      turnUrls: turn.urls,
    });
    return {
      provider: adapter.name,
      iceServers,
      expiresAt: new Date(issuedAt.getTime() + turn.ttlSeconds * 1000),
    };
  }
}
