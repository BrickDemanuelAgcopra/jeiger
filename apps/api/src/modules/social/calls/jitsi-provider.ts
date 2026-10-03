/**
 * Calls on the deployment's own Jitsi Meet (`SOC-3`; feature map §19 "RTC
 * provider", §36 "RTC"; TASK-104a · ADR-156).
 *
 * JEIGER owns the call — who may ring whom, ringing, answering, the limits —
 * and Jitsi carries the media. What crosses between them is one **room token**
 * per party: Prosody's token authentication admits a client to a room only
 * with a JWT this service signed, so nobody reaches a call's room by guessing
 * its name, and a token admits its holder to that one room and no other.
 *
 * ## The token, as verified (lib-jitsi-meet `doc/tokens.md`, 2026-10-03)
 *
 * Prosody runs `authentication = "token"` with `app_id` and `app_secret`; the
 * token is **HS256**-signed with the secret and carries `iss` = the app id,
 * `aud` (one of Prosody's accepted audiences), `sub` = the lowercase domain,
 * `room` = the room name, `exp`, and an optional `context.user`. The web
 * client takes it as the `jwt` URL parameter. Only the account id goes into
 * `context.user` — Jitsi shows it to nobody, and a display name is the
 * client's to set.
 *
 * ## Lifetimes
 *
 * The caller's token lasts to the end of the ring plus the longest call; the
 * callee's to the call's own cap. Prosody checks a token when a client
 * connects, so a party whose network drops can rejoin for as long as the call
 * may last, and not after. A second device of the same person cannot join:
 * tokens are issued only by start and accept, and its accept is refused.
 *
 * ## Unavailable, not broken
 *
 * `calls.rtc_provider = 'none'` (shipped), or `jitsi` with no domain, no app
 * id or no `JITSI_APP_SECRET`, resolves unavailable and signs nothing. The
 * secret is never logged.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  JitsiSessionSchema,
  jitsiRoomName,
  jitsiRoomUrl,
  type CallMedia,
  type JitsiSession,
  type RtcProvider,
} from '@jeiger/contracts';
import { SignJWT } from 'jose';

import { EnvService } from '../../../env/env.service.js';
import { ConfigStore } from '../../config/config-store.service.js';

/** Clock slack allowed on `nbf`, for a Prosody whose clock runs a little behind. */
export const JITSI_NOT_BEFORE_SKEW_SECONDS = 30;

export class RtcUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RtcUnavailableError';
  }
}

/** A clock a test can pin. */
export const JITSI_CLOCK = Symbol.for('jeiger:social:jitsi-clock');
export type JitsiClock = () => Date;

export interface JitsiIssueInput {
  readonly callId: string;
  readonly userId: string;
  readonly media: CallMedia;
  /** When the token stops admitting its holder. */
  readonly until: Date;
}

export interface IssuedJitsiSession {
  readonly provider: Exclude<RtcProvider, 'none'>;
  readonly session: JitsiSession;
  readonly expiresAt: Date;
}

/** The provider as the Super Admin reads it. */
export interface JitsiProviderStatus {
  readonly name: RtcProvider;
  readonly configured: boolean;
  readonly domain: string | null;
  readonly appId: string | null;
  readonly audience: string;
}

@Injectable()
export class JitsiTokenService {
  private readonly clock: JitsiClock;

  constructor(
    private readonly config: ConfigStore,
    private readonly env: EnvService,
    @Optional() @Inject(JITSI_CLOCK) clock?: JitsiClock,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /** Whether calls can be connected at all right now — nothing is signed. */
  async available(): Promise<boolean> {
    return (await this.status()).configured;
  }

  async status(): Promise<JitsiProviderStatus> {
    const [name, jitsi] = await Promise.all([
      this.config.get('calls.rtc_provider', {}),
      this.config.get('calls.jitsi', {}),
    ]);
    return {
      name,
      configured:
        name === 'jitsi' &&
        jitsi.domain !== null &&
        jitsi.appId !== null &&
        this.secret() !== undefined,
      domain: jitsi.domain,
      appId: jitsi.appId,
      audience: jitsi.audience,
    };
  }

  /** @throws {RtcUnavailableError} when Jitsi is not chosen or not fully configured. */
  async issue(input: JitsiIssueInput): Promise<IssuedJitsiSession> {
    const [name, jitsi, relayOnly] = await Promise.all([
      this.config.get('calls.rtc_provider', {}),
      this.config.get('calls.jitsi', {}),
      this.config.get('calls.relay_only', {}),
    ]);
    const secret = this.secret();
    if (name !== 'jitsi' || jitsi.domain === null || jitsi.appId === null || secret === undefined) {
      throw new RtcUnavailableError('Calls are not available right now.');
    }

    const now = Math.floor(this.clock().getTime() / 1000);
    const roomName = jitsiRoomName(input.callId);
    const jwt = await new SignJWT({ room: roomName, context: { user: { id: input.userId } } })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(jitsi.appId)
      .setAudience(jitsi.audience)
      .setSubject(jitsi.domain)
      .setIssuedAt(now)
      .setNotBefore(now - JITSI_NOT_BEFORE_SKEW_SECONDS)
      .setExpirationTime(Math.floor(input.until.getTime() / 1000))
      .sign(new TextEncoder().encode(secret));

    const p2p = !relayOnly;
    const startAudioOnly = input.media === 'audio';
    const session = JitsiSessionSchema.parse({
      domain: jitsi.domain,
      roomName,
      jwt,
      url: jitsiRoomUrl({ domain: jitsi.domain, roomName, jwt, p2p, startAudioOnly }),
      p2p,
      startAudioOnly,
    });
    return { provider: 'jitsi', session, expiresAt: input.until };
  }

  private secret(): string | undefined {
    return this.env.optional('JITSI_APP_SECRET') || undefined;
  }
}
