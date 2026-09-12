/**
 * The two HTTP clients the push transports need (`NOT-1`, P34).
 *
 * Separated from the adapters so each one is a pure translation between a
 * vendor's API and `PushDelivery`, testable with a four-line fake — the
 * `SendGridClient` arrangement. There are two implementations rather than one
 * because the two vendors do not speak the same protocol:
 *
 * - **FCM is ordinary HTTPS**, so {@link FetchPushHttp} is the runtime's own
 *   `fetch` with a timeout.
 * - **APNs is HTTP/2 only**, and Node's `fetch` (undici) does not speak HTTP/2
 *   at all. A request to `api.push.apple.com` over 1.1 is refused at the TLS
 *   ALPN handshake, which surfaces as a socket error rather than as anything
 *   naming the cause — so {@link Http2PushHttp} uses `node:http2` directly.
 *
 * ## The HTTP/2 session is pooled, and that is the whole point of HTTP/2 here
 *
 * Apple's documentation is explicit that a provider should keep a connection
 * open and multiplex over it; opening one per notification means a TLS
 * handshake per notification, and Apple rate-limits providers that do. So a
 * session is cached per origin and reused until it closes, and a closed or
 * errored session is dropped from the cache rather than reused — a destroyed
 * session accepts `request()` and then fails every stream, which would turn one
 * network blip into a permanently broken transport for the life of the process.
 */

import { connect, constants, type ClientHttp2Session } from 'node:http2';

import { Logger } from '@nestjs/common';

import { PROVIDER_TIMEOUT_MS } from '../notification.constants.js';
import type { PushHttp, PushHttpRequest, PushHttpResponse } from './push.types.js';

/** FCM: ordinary HTTPS through the runtime's `fetch`. */
export class FetchPushHttp implements PushHttp {
  async post(request: PushHttpRequest): Promise<PushHttpResponse> {
    const response = await fetch(`${request.origin}${request.path}`, {
      method: 'POST',
      headers: { ...request.headers },
      body: request.body,
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });

    return { status: response.status, body: await response.text() };
  }
}

/**
 * APNs: HTTP/2 with a pooled session per origin.
 *
 * Not an `@Injectable()`: it holds a socket, and the adapter that owns it is
 * the only thing that should decide when that socket exists. It is constructed
 * as the adapter's default argument, exactly as `FetchPushHttp` is.
 */
export class Http2PushHttp implements PushHttp {
  private readonly logger = new Logger(Http2PushHttp.name);
  private readonly sessions = new Map<string, ClientHttp2Session>();

  async post(request: PushHttpRequest): Promise<PushHttpResponse> {
    const session = this.sessionFor(request.origin);

    return new Promise<PushHttpResponse>((resolve, reject) => {
      const stream = session.request({
        [constants.HTTP2_HEADER_METHOD]: 'POST',
        [constants.HTTP2_HEADER_PATH]: request.path,
        ...request.headers,
      });

      let status = 0;
      const chunks: Buffer[] = [];
      let settled = false;

      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        stream.close(constants.NGHTTP2_CANCEL);
        reject(error);
      };

      stream.setTimeout(PROVIDER_TIMEOUT_MS, () => {
        fail(new Error(`APNs did not answer within ${String(PROVIDER_TIMEOUT_MS)}ms`));
      });

      stream.on('response', (headers) => {
        const value = headers[constants.HTTP2_HEADER_STATUS];
        status = typeof value === 'number' ? value : Number(value ?? 0);
      });
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('error', fail);
      stream.on('end', () => {
        if (settled) return;
        settled = true;
        resolve({ status, body: Buffer.concat(chunks).toString('utf8') });
      });

      stream.end(request.body);
    });
  }

  /** Close every pooled session. Called when the adapter shuts down. */
  close(): void {
    for (const [origin, session] of this.sessions) {
      session.close();
      this.sessions.delete(origin);
    }
  }

  private sessionFor(origin: string): ClientHttp2Session {
    const existing = this.sessions.get(origin);
    // `closed`/`destroyed` matter separately: a gracefully closed session is
    // done accepting streams, and a destroyed one fails them. Either way the
    // cache entry is no longer usable.
    if (existing !== undefined && !existing.closed && !existing.destroyed) return existing;

    const session = connect(origin);
    // Dropped from the cache on the way out rather than on the way in, so the
    // next call opens a fresh one instead of reusing a corpse.
    const forget = (): void => {
      if (this.sessions.get(origin) === session) this.sessions.delete(origin);
    };
    session.on('close', forget);
    session.on('goaway', forget);
    session.on('error', (error) => {
      forget();
      // Logged and not rethrown: an unhandled `error` on a session with no
      // in-flight stream would crash the worker, and the stream that cares
      // about this failure gets its own `error` event.
      this.logger.warn(`HTTP/2 session to ${origin} failed: ${error.message}`);
    });

    this.sessions.set(origin, session);
    return session;
  }
}
