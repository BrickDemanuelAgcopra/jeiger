/**
 * Apple Push Notification service — the iOS half of the push channel
 * (`NOT-1`, P34).
 *
 * Token-based authentication (`APNS_KEY_ID` / `APNS_TEAM_ID` /
 * `APNS_PRIVATE_KEY_PATH`) rather than a certificate, because that is what the
 * env schema already declares and because a provider token is a key rotation
 * rather than a yearly certificate renewal that silently expires.
 *
 * ## Three details that are easy to get wrong and fail invisibly
 *
 * 1. **The provider token is an ES256 JWT with `kid` in the header**, `iss` the
 *    team id and `iat` a Unix second. Apple rejects a token older than an hour
 *    and *also* rejects a provider that mints a new one per notification — the
 *    documented guidance is to reuse one for its lifetime — so it is cached for
 *    fifty minutes and re-signed after that.
 * 2. **`apns-topic` is the bundle id**, and it is required for an alert push.
 *    Omitting it produces `400 MissingTopic`, which reads like a code bug and
 *    is a configuration one.
 * 3. **Sandbox and production are different hosts, not different payloads.** A
 *    development build's token is meaningless to the production host and comes
 *    back `400 BadDeviceToken` — the same status a genuinely dead token gives.
 *    That ambiguity is why `APNS_ENVIRONMENT` is an explicit env value rather
 *    than something derived from `NODE_ENV`: a TestFlight build is a
 *    production-signed app running against staging, and guessing from
 *    `NODE_ENV` would send its tokens to the wrong host and then prune them.
 *
 * ## What counts as a dead token
 *
 * `410 Gone` (Apple's "this token is no longer active") and `400` with a reason
 * of `BadDeviceToken` or `DeviceTokenNotForTopic`. Everything else — `429`,
 * `500`, `503` — is Apple asking for a retry and leaves the row alone.
 *
 * `Unregistered` arrives as the reason on the 410, so the reason is read in
 * both cases rather than trusting the status alone.
 */

import { readFile } from 'node:fs/promises';

import { Injectable, Logger, Optional, type OnModuleDestroy } from '@nestjs/common';
import { SignJWT, importPKCS8 } from 'jose';
import { z } from 'zod';

import { EnvService } from '../../../env/env.service.js';
import type { PushTarget } from '../notification.types.js';
import { Http2PushHttp } from './push-http.js';
import type { PushContent, PushDelivery, PushHttp, PushTransport } from './push.types.js';

const APNS_PRODUCTION_ORIGIN = 'https://api.push.apple.com';
const APNS_SANDBOX_ORIGIN = 'https://api.sandbox.push.apple.com';

/**
 * How long a provider token is reused.
 *
 * Apple rejects one older than an hour; fifty minutes leaves room for a clock
 * that is a few minutes fast without ever reaching the limit.
 */
const PROVIDER_TOKEN_TTL_MS = 50 * 60_000;

/** Apple's reasons that mean "never send to this token again". */
const PERMANENT_APNS_REASONS = new Set([
  'Unregistered',
  'BadDeviceToken',
  'DeviceTokenNotForTopic',
]);

/** APNs's error body: `{"reason":"BadDeviceToken"}`. */
const ApnsErrorSchema = z.object({ reason: z.string().optional() }).loose();

interface CachedProviderToken {
  readonly jwt: string;
  readonly mintedAtMs: number;
}

@Injectable()
export class ApnsPushAdapter implements PushTransport, OnModuleDestroy {
  readonly name = 'apns';
  readonly platform = 'ios' as const;

  private readonly logger = new Logger(ApnsPushAdapter.name);
  private providerToken: CachedProviderToken | null = null;
  private minting: Promise<CachedProviderToken> | null = null;

  constructor(
    private readonly env: EnvService,
    @Optional() private readonly http: PushHttp = new Http2PushHttp(),
  ) {}

  /**
   * All four values are needed, and reporting "configured" on three of them
   * would turn a misconfiguration into a per-job failure rather than a channel
   * that is honestly dark.
   */
  isConfigured(): boolean {
    return (
      this.env.optional('APNS_TEAM_ID') !== undefined &&
      this.env.optional('APNS_KEY_ID') !== undefined &&
      this.env.optional('APNS_PRIVATE_KEY_PATH') !== undefined &&
      this.env.optional('APNS_BUNDLE_ID') !== undefined
    );
  }

  onModuleDestroy(): void {
    if (this.http instanceof Http2PushHttp) this.http.close();
  }

  async send(
    message: PushContent,
    targets: readonly PushTarget[],
  ): Promise<readonly PushDelivery[]> {
    const topic = this.env.optional('APNS_BUNDLE_ID');
    if (topic === undefined) throw new Error('APNS_BUNDLE_ID is not set.');

    const jwt = await this.token();
    const origin = this.origin();
    const body = payload(message);
    const deliveries: PushDelivery[] = [];

    // Sequential over at most `PUSH_FANOUT_LIMIT` devices, and cheap: they all
    // multiplex over the one pooled HTTP/2 session.
    for (const target of targets) {
      // oxlint-disable-next-line no-await-in-loop -- see above.
      deliveries.push(await this.sendOne(origin, topic, jwt, body, target.token));
    }
    return deliveries;
  }

  private async sendOne(
    origin: string,
    topic: string,
    jwt: string,
    body: string,
    token: string,
  ): Promise<PushDelivery> {
    let response;
    try {
      response = await this.http.post({
        origin,
        path: `/3/device/${token}`,
        headers: {
          authorization: `bearer ${jwt}`,
          'apns-topic': topic,
          // An alert the user sees. `background` would be silent and is what a
          // data-only push uses; every template on this channel has copy.
          'apns-push-type': 'alert',
          // 10 = deliver immediately. 5 would let iOS batch for battery, which
          // for a cycle deadline is a forfeit.
          'apns-priority': '10',
          'content-type': 'application/json',
        },
        body,
      });
    } catch (error) {
      return {
        token,
        ok: false,
        unregistered: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    if (response.status === 200) {
      return { token, ok: true, unregistered: false };
    }

    const reason = apnsReason(response.body);
    return {
      token,
      ok: false,
      unregistered: response.status === 410 || PERMANENT_APNS_REASONS.has(reason),
      error: `APNs ${String(response.status)} ${reason}`,
    };
  }

  /**
   * Production unless `APNS_ENVIRONMENT=sandbox`.
   *
   * Defaulting to production is the safer direction: a production token sent to
   * the sandbox host is refused with `BadDeviceToken`, which this adapter would
   * then prune — so a deployment that forgot the variable should fail to reach
   * development devices rather than delete every real one.
   */
  private origin(): string {
    return this.env.optional('APNS_ENVIRONMENT') === 'sandbox'
      ? APNS_SANDBOX_ORIGIN
      : APNS_PRODUCTION_ORIGIN;
  }

  private async token(): Promise<string> {
    const cached = this.providerToken;
    if (cached !== null && Date.now() - cached.mintedAtMs < PROVIDER_TOKEN_TTL_MS) {
      return cached.jwt;
    }

    this.minting ??= this.mint().finally(() => {
      this.minting = null;
    });

    const fresh = await this.minting;
    this.providerToken = fresh;
    return fresh.jwt;
  }

  private async mint(): Promise<CachedProviderToken> {
    const teamId = this.env.optional('APNS_TEAM_ID');
    const keyId = this.env.optional('APNS_KEY_ID');
    const keyPath = this.env.optional('APNS_PRIVATE_KEY_PATH');
    if (teamId === undefined || keyId === undefined || keyPath === undefined) {
      throw new Error('APNS_TEAM_ID, APNS_KEY_ID and APNS_PRIVATE_KEY_PATH must all be set.');
    }

    let pem: string;
    try {
      pem = await readFile(keyPath, 'utf8');
    } catch (error) {
      throw new Error(
        `APNs signing key at ${keyPath} is unreadable: ` +
          (error instanceof Error ? error.message : String(error)),
        { cause: error },
      );
    }

    const key = await importPKCS8(pem, 'ES256');
    const jwt = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: keyId })
      .setIssuer(teamId)
      .setIssuedAt(Math.floor(Date.now() / 1_000))
      .sign(key);

    this.logger.log(`minted an APNs provider token with key ${keyId}`);
    return { jwt, mintedAtMs: Date.now() };
  }
}

/**
 * The APNs payload for one message.
 *
 * The deep link travels in a custom key beside `aps` rather than inside it:
 * `aps` is Apple's reserved namespace and an unknown key in it is a `400
 * BadMessageId`. `mutable-content` is set so a notification-service extension
 * could later attach an image (`HOME-5`'s gift previews) without changing the
 * server.
 *
 * Exported for the test: the nesting is the part that is easy to get wrong.
 */
export function payload(message: PushContent): string {
  return JSON.stringify({
    aps: {
      alert: { title: message.title, body: message.body },
      sound: 'default',
      'mutable-content': 1,
    },
    ...message.data,
  });
}

/** Apple's `reason`, or an empty string when the body was not its JSON. */
export function apnsReason(body: string): string {
  try {
    const parsed = ApnsErrorSchema.safeParse(JSON.parse(body) as unknown);
    return parsed.success ? (parsed.data.reason ?? '') : '';
  } catch {
    return '';
  }
}
