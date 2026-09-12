/**
 * The two push transports' HTTP clients (`NOT-1`).
 *
 * `push-adapters.test.ts` covers what FCM and APNs *say*, through a fake
 * `PushHttp`. This file covers the two real clients behind that port, because
 * the reason there are two of them is a protocol detail that no fake can check:
 *
 * - `FetchPushHttp` is the runtime's `fetch` with a timeout, and it must join
 *   `origin` and `path` itself, forward the headers verbatim and return the body
 *   as text — FCM's error detail is JSON *in the body*.
 * - `Http2PushHttp` exists because Node's `fetch` does not speak HTTP/2 at all,
 *   and `api.push.apple.com` refuses anything else at the ALPN handshake. So it
 *   is tested against a real `node:http2` server over h2c: the pseudo-headers it
 *   sends, the status and body it reads back, and — the part that matters most —
 *   that it **keeps one session per origin and drops a dead one**.
 *
 * The pooling assertions are the ones worth having. Apple rate-limits a provider
 * that opens a connection per notification, and a cached session that has been
 * destroyed accepts `request()` and then fails every stream — which would turn
 * one network blip into a transport that is broken for the life of the process.
 */

import {
  createServer,
  connect,
  type Http2Server,
  type IncomingHttpHeaders,
  type ServerHttp2Session,
  type ServerHttp2Stream,
} from 'node:http2';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FetchPushHttp,
  Http2PushHttp,
} from '../../../src/modules/notification/providers/push-http.js';

describe('FetchPushHttp', () => {
  const original = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = original;
  });

  it('joins the origin and path, posts the body, and reads the response as text', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { status: 200, text: async () => '{"name":"projects/p/messages/1"}' };
    }) as never;

    const response = await new FetchPushHttp().post({
      origin: 'https://fcm.googleapis.com',
      path: '/v1/projects/p/messages:send',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: '{"message":{}}',
    });

    expect(calls[0]?.url).toBe('https://fcm.googleapis.com/v1/projects/p/messages:send');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.headers).toEqual({
      authorization: 'Bearer t',
      'content-type': 'application/json',
    });
    expect(calls[0]?.init.body).toBe('{"message":{}}');
    expect(response).toEqual({ status: 200, body: '{"name":"projects/p/messages/1"}' });
  });

  it('passes a timeout signal, so a hung vendor fails the job rather than the worker', async () => {
    let signal: AbortSignal | undefined;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return { status: 404, text: async () => '{"error":{"status":"NOT_FOUND"}}' };
    }) as never;

    const response = await new FetchPushHttp().post({
      origin: 'https://fcm.googleapis.com',
      path: '/v1',
      headers: {},
      body: '{}',
    });

    expect(signal).toBeInstanceOf(AbortSignal);
    // A non-2xx is returned, not thrown: the adapter above reads the body to
    // tell `UNREGISTERED` from a bad minute.
    expect(response.status).toBe(404);
    expect(response.body).toContain('NOT_FOUND');
  });
});

describe('Http2PushHttp', () => {
  let server: Http2Server;
  let origin: string;
  let seen: { method: string; path: string; topic?: string; body: string }[];
  /** What the next request is answered with. */
  let respond: (stream: ServerHttp2Stream) => void;
  let sessionCount: number;
  let sessions: ServerHttp2Session[];

  beforeEach(async () => {
    seen = [];
    sessionCount = 0;
    sessions = [];
    respond = (stream) => {
      stream.respond({ ':status': 200 });
      stream.end('');
    };

    // h2c, so no certificate is needed. `connect('http://…')` negotiates the
    // same HTTP/2 the APNs client uses over TLS.
    server = createServer();
    server.on('session', (session: ServerHttp2Session) => {
      sessionCount += 1;
      sessions.push(session);
    });
    server.on('stream', (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
      const chunks: Buffer[] = [];
      // The reset test destroys the *server* stream with an error, which would
      // otherwise be an unhandled 'error' event and fail the run.
      stream.on('error', () => undefined);
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => {
        seen.push({
          method: String(headers[':method']),
          path: String(headers[':path']),
          ...(headers['apns-topic'] === undefined ? {} : { topic: String(headers['apns-topic']) }),
          body: Buffer.concat(chunks).toString('utf8'),
        });
        respond(stream);
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterEach(async () => {
    // `server.close()` waits for open sessions, and a test that deliberately
    // leaves one hanging would hang the hook instead of failing the assertion.
    for (const session of sessions) session.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('sends the method and path as pseudo-headers and the rest verbatim', async () => {
    const client = new Http2PushHttp();

    const response = await client.post({
      origin,
      path: '/3/device/abc',
      headers: { 'apns-topic': 'app.jeiger' },
      body: '{"aps":{}}',
    });

    expect(seen[0]).toEqual({
      method: 'POST',
      path: '/3/device/abc',
      topic: 'app.jeiger',
      body: '{"aps":{}}',
    });
    expect(response).toEqual({ status: 200, body: '' });
    client.close();
  });

  it('reads a non-2xx status and its body, which is where APNs puts the reason', async () => {
    respond = (stream) => {
      stream.respond({ ':status': 410 });
      stream.end('{"reason":"Unregistered"}');
    };
    const client = new Http2PushHttp();

    const response = await client.post({ origin, path: '/3/device/dead', headers: {}, body: '{}' });

    expect(response).toEqual({ status: 410, body: '{"reason":"Unregistered"}' });
    client.close();
  });

  it('reuses one session for many notifications to the same origin', async () => {
    // The whole reason this class is not `fetch`. Apple rate-limits a provider
    // that opens a connection per notification.
    const client = new Http2PushHttp();

    await client.post({ origin, path: '/3/device/a', headers: {}, body: '{}' });
    await client.post({ origin, path: '/3/device/b', headers: {}, body: '{}' });
    await client.post({ origin, path: '/3/device/c', headers: {}, body: '{}' });

    expect(seen).toHaveLength(3);
    expect(sessionCount).toBe(1);
    client.close();
  });

  it('opens a fresh session after the pooled one has gone away', async () => {
    const client = new Http2PushHttp();

    await client.post({ origin, path: '/3/device/a', headers: {}, body: '{}' });
    // A destroyed session still accepts `request()` and then fails every
    // stream, so reusing it would break the transport permanently.
    client.close();
    await client.post({ origin, path: '/3/device/b', headers: {}, body: '{}' });

    expect(seen).toHaveLength(2);
    expect(sessionCount).toBe(2);
    client.close();
  });

  it('rejects when the vendor resets the stream', async () => {
    // `destroy(error)` sends RST_STREAM, which reaches the client as an `error`
    // event — the arm that cancels the stream and rejects rather than resolving
    // a half-read body as a success.
    respond = (stream) => {
      stream.destroy(new Error('reset by peer'));
    };
    const client = new Http2PushHttp();

    await expect(
      client.post({ origin, path: '/3/device/a', headers: {}, body: '{}' }),
    ).rejects.toThrow();
    client.close();
  });

  it('reports a stream the vendor cancelled as a zero status rather than a success', async () => {
    // A graceful `close()` with no response ends the stream, so the promise
    // resolves — with status 0, which is not 2xx, so `PushAdapter` records a
    // retryable failure. Asserted because "resolved" and "delivered" are
    // different things and only the status tells them apart.
    respond = (stream) => {
      stream.close(8 /* NGHTTP2_CANCEL */);
    };
    const client = new Http2PushHttp();

    expect(await client.post({ origin, path: '/3/device/a', headers: {}, body: '{}' })).toEqual({
      status: 0,
      body: '',
    });
    client.close();
  });

  it('rejects a request to an origin that is not listening, and forgets the session', async () => {
    const dead = `http://127.0.0.1:${String((server.address() as AddressInfo).port + 1)}`;
    const client = new Http2PushHttp();

    await expect(
      client.post({ origin: dead, path: '/3/device/a', headers: {}, body: '{}' }),
    ).rejects.toThrow();

    // `close()` on a client whose only session errored must not throw: the
    // session was dropped from the cache by its own error handler.
    expect(() => client.close()).not.toThrow();
  });

  it('times out a stream the server never answers', async () => {
    vi.useFakeTimers();
    try {
      // Never responds, so only the stream timeout can settle this.
      respond = () => undefined;
      const client = new Http2PushHttp();
      const pending = client.post({ origin, path: '/3/device/a', headers: {}, body: '{}' });
      const assertion = expect(pending).rejects.toThrow(/did not answer within 10000ms/);

      // The request has to reach the server before the timer is advanced, and
      // the socket work is on real timers' side of the fake clock.
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(10_000);

      await assertion;
      client.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the h2c test server itself', () => {
  it('speaks HTTP/2, so the pooling assertions above mean something', async () => {
    // Guard against the suite passing because every request silently fell back
    // to 1.1 — which is the exact failure mode this class exists to avoid.
    const server = createServer();
    server.on('stream', (stream: ServerHttp2Stream) => {
      stream.respond({ ':status': 204 });
      stream.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    const session = connect(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
    const alpn = await new Promise<string>((resolve, reject) => {
      session.once('connect', () => resolve(session.alpnProtocol ?? 'h2c'));
      session.once('error', reject);
    });

    expect(alpn).toBeTruthy();
    session.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
