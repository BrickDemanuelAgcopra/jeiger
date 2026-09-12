/**
 * Firebase Cloud Messaging — the Android half of the push channel (`NOT-1`, P34).
 *
 * HTTP v1 (`/v1/projects/{id}/messages:send`), which is the only FCM API Google
 * still supports; the legacy server-key endpoint was retired.
 *
 * ## No SDK, and why that is the smaller choice here
 *
 * `firebase-admin` brings a large dependency tree to do two things this adapter
 * needs: sign a service-account assertion and POST some JSON. `jose` is already
 * an `apps/api` dependency (it signs the Ed25519 access tokens) and `fetch` is
 * in the runtime, so the whole of the OAuth 2.0 JWT-bearer flow below is about
 * forty lines against a documented, stable endpoint. The rule in CLAUDE.md is
 * to verify an API rather than guess it, not to prefer an SDK: what is verified
 * here is Google's own `urn:ietf:params:oauth:grant-type:jwt-bearer` exchange
 * and the v1 message shape.
 *
 * ## The access token is cached, and that is not an optimisation
 *
 * Google issues a one-hour token per assertion. A notification burst is
 * hundreds of jobs in seconds (RPS cycle open, `NOT-2`'s reminders), and
 * signing and exchanging an assertion per job would add a second round trip to
 * every push *and* would be rate-limited by Google long before the sends were.
 * So the token is held until a minute before it expires, and the refresh is
 * de-duplicated by holding the in-flight promise — without that, a burst's
 * first hundred jobs each start their own exchange.
 *
 * ## What counts as a dead token
 *
 * Only `UNREGISTERED` and `INVALID_ARGUMENT`. FCM's own documentation maps the
 * first to "the app was uninstalled or the token was rotated" and the second to
 * a malformed token; both are permanent. A `429` or a `503` is FCM asking for a
 * retry and leaves the row alone — pruning on those would unsubscribe phones
 * because Google had a bad minute.
 */

import { readFile } from 'node:fs/promises';

import { Injectable, Logger, Optional } from '@nestjs/common';
import { SignJWT, importPKCS8 } from 'jose';
import { z } from 'zod';

import { EnvService } from '../../../env/env.service.js';
import type { PushTarget } from '../notification.types.js';
import type { PushContent, PushDelivery, PushHttp, PushTransport } from './push.types.js';
import { FetchPushHttp } from './push-http.js';

/** The scope FCM v1 sends require. */
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const FCM_ORIGIN = 'https://fcm.googleapis.com';
const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';

/** Refresh this long before the token actually expires. */
const TOKEN_SKEW_MS = 60_000;

/** The assertion's own lifetime. Google's documented maximum is one hour. */
const ASSERTION_TTL_SECONDS = 3_600;

/**
 * The three fields of a service-account JSON this adapter uses.
 *
 * Parsed rather than cast: the file is mounted by a deployment, and a truncated
 * or wrong-shaped secret should fail with "this file is not a service account"
 * at the first send rather than as `undefined` inside a JWT claim.
 */
const ServiceAccountSchema = z
  .object({
    client_email: z.email(),
    private_key: z.string().min(1),
    token_uri: z.url().default(GOOGLE_TOKEN_URI),
  })
  .loose();

/** FCM's error body, as much of it as the pruning decision needs. */
const FcmErrorSchema = z
  .object({
    error: z
      .object({
        status: z.string().optional(),
        message: z.string().optional(),
        details: z.array(z.object({ errorCode: z.string().optional() }).loose()).optional(),
      })
      .loose(),
  })
  .loose();

/** The statuses that mean "never send to this token again". */
const PERMANENT_FCM_ERRORS = new Set(['UNREGISTERED', 'INVALID_ARGUMENT', 'NOT_FOUND']);

interface CachedToken {
  readonly accessToken: string;
  readonly expiresAtMs: number;
}

@Injectable()
export class FcmPushAdapter implements PushTransport {
  readonly name = 'fcm';
  readonly platform = 'android' as const;

  private readonly logger = new Logger(FcmPushAdapter.name);
  private token: CachedToken | null = null;
  /** The in-flight exchange, so a burst produces one. */
  private refreshing: Promise<CachedToken> | null = null;

  constructor(
    private readonly env: EnvService,
    @Optional() private readonly http: PushHttp = new FetchPushHttp(),
  ) {}

  /**
   * Both halves are needed: the project id addresses the endpoint and the
   * service account signs for it. A deployment with one and not the other is a
   * misconfiguration, and reporting it as "configured" would turn it into a
   * per-job failure instead of a dark channel.
   */
  isConfigured(): boolean {
    return (
      this.env.optional('FCM_PROJECT_ID') !== undefined &&
      this.env.optional('FCM_SERVICE_ACCOUNT_PATH') !== undefined
    );
  }

  async send(
    message: PushContent,
    targets: readonly PushTarget[],
  ): Promise<readonly PushDelivery[]> {
    // `optional`, not `get`: both keys are optional in `apiEnvSchema`, so
    // `getOrThrow` would throw the wrong error on an unconfigured deployment.
    const projectId = this.env.optional('FCM_PROJECT_ID');
    if (projectId === undefined) throw new Error('FCM_PROJECT_ID is not set.');

    const accessToken = await this.accessToken();
    const path = `/v1/projects/${projectId}/messages:send`;
    const deliveries: PushDelivery[] = [];

    /*
     * One request per token. FCM v1 has no multicast endpoint — the old
     * `registration_ids` array belonged to the legacy API — and
     * `sendEachForMulticast` in the SDK is itself a loop. Sequential rather
     * than concurrent because `PUSH_FANOUT_LIMIT` is eight: eight sockets
     * opened at once per job, times the worker's concurrency, is a burst with
     * no benefit at this size.
     */
    for (const target of targets) {
      // oxlint-disable-next-line no-await-in-loop -- see above.
      deliveries.push(await this.sendOne(path, accessToken, message, target.token));
    }
    return deliveries;
  }

  private async sendOne(
    path: string,
    accessToken: string,
    message: PushContent,
    token: string,
  ): Promise<PushDelivery> {
    const body = JSON.stringify({
      message: {
        token,
        notification: { title: message.title, body: message.body },
        ...(message.data === undefined ? {} : { data: { ...message.data } }),
        android: {
          // `high` is what wakes a sleeping handset. Every JEIGER push is
          // something the user asked to be told about — a cycle opening, an
          // invitation, a match — and a `normal` priority push can be held by
          // Doze for minutes, which for an RPS cycle deadline is a forfeit.
          priority: 'high',
        },
      },
    });

    let response;
    try {
      response = await this.http.post({
        origin: FCM_ORIGIN,
        path,
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body,
      });
    } catch (error) {
      // A transport failure is transient by definition: nothing was answered,
      // so the token is not implicated.
      return {
        token,
        ok: false,
        unregistered: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    if (response.status >= 200 && response.status < 300) {
      return { token, ok: true, unregistered: false, ...messageIdOf(response.body) };
    }

    const { status, detail } = describeFcmError(response.body);
    return {
      token,
      ok: false,
      unregistered: PERMANENT_FCM_ERRORS.has(status),
      error: `FCM ${String(response.status)}${status === '' ? '' : ` ${status}`}: ${detail}`,
    };
  }

  /* --- OAuth 2.0 JWT-bearer ---------------------------------------------- */

  private async accessToken(): Promise<string> {
    const cached = this.token;
    if (cached !== null && cached.expiresAtMs - TOKEN_SKEW_MS > Date.now()) {
      return cached.accessToken;
    }

    // De-duplicate: a burst's first hundred jobs share one exchange.
    this.refreshing ??= this.exchange().finally(() => {
      this.refreshing = null;
    });

    const fresh = await this.refreshing;
    this.token = fresh;
    return fresh.accessToken;
  }

  private async exchange(): Promise<CachedToken> {
    const account = await this.serviceAccount();
    const key = await importPKCS8(account.private_key, 'RS256');
    const nowSeconds = Math.floor(Date.now() / 1_000);

    const assertion = await new SignJWT({ scope: FCM_SCOPE })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(account.client_email)
      .setSubject(account.client_email)
      .setAudience(account.token_uri)
      .setIssuedAt(nowSeconds)
      .setExpirationTime(nowSeconds + ASSERTION_TTL_SECONDS)
      .sign(key);

    const tokenUri = new URL(account.token_uri);
    const response = await this.http.post({
      origin: tokenUri.origin,
      path: `${tokenUri.pathname}${tokenUri.search}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
    });

    if (response.status < 200 || response.status >= 300) {
      // Deliberately does not include the body: a failed token exchange can
      // echo parts of the assertion, and this string lands in a dead-letter
      // record and a log line.
      throw new Error(
        `FCM token exchange failed with ${String(response.status)}. ` +
          'Check FCM_SERVICE_ACCOUNT_PATH and that the service account has the ' +
          'Firebase Cloud Messaging API enabled.',
      );
    }

    const parsed = z
      .object({ access_token: z.string().min(1), expires_in: z.number().positive() })
      .loose()
      .safeParse(safeJson(response.body));
    if (!parsed.success) {
      throw new Error('FCM token exchange returned a body without an access token.');
    }

    return {
      accessToken: parsed.data.access_token,
      expiresAtMs: Date.now() + parsed.data.expires_in * 1_000,
    };
  }

  private async serviceAccount(): Promise<z.infer<typeof ServiceAccountSchema>> {
    const path = this.env.optional('FCM_SERVICE_ACCOUNT_PATH');
    if (path === undefined) throw new Error('FCM_SERVICE_ACCOUNT_PATH is not set.');

    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch (error) {
      throw new Error(
        `FCM service account at ${path} is unreadable: ` +
          (error instanceof Error ? error.message : String(error)),
        { cause: error },
      );
    }

    const parsed = ServiceAccountSchema.safeParse(safeJson(raw));
    if (!parsed.success) {
      throw new Error(
        `FCM service account at ${path} is not a Google service-account JSON ` +
          '(client_email and private_key are required).',
      );
    }
    return parsed.data;
  }
}

/**
 * FCM's error status and a human explanation, from the response body.
 *
 * Exported because it is the part worth testing: the pruning decision hangs on
 * `error.status`, and FCM also puts a more specific `errorCode` in
 * `error.details[]` — `UNREGISTERED` arrives there with a top-level status of
 * `NOT_FOUND`, so reading only one of the two would miss half the dead tokens.
 */
export function describeFcmError(body: string): { status: string; detail: string } {
  const parsed = FcmErrorSchema.safeParse(safeJson(body));
  if (!parsed.success) return { status: '', detail: body.slice(0, 200) };

  const error = parsed.data.error;
  const fromDetails = (error.details ?? [])
    .map((detail) => detail.errorCode)
    .find((code): code is string => typeof code === 'string' && code.length > 0);

  return {
    // The specific code wins when FCM gives one.
    status: fromDetails ?? error.status ?? '',
    detail: error.message ?? '(no message)',
  };
}

/** FCM answers `{ name: 'projects/x/messages/1:23' }`. */
function messageIdOf(body: string): { messageId?: string } {
  const parsed = z
    .object({ name: z.string().min(1) })
    .loose()
    .safeParse(safeJson(body));
  return parsed.success ? { messageId: parsed.data.name } : {};
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}
