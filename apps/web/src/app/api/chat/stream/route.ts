/**
 * `GET /api/chat/stream` — live messages and inbox items, as SSE (`SOC-1`).
 *
 * The browser holds no token, so it cannot open `/ws/chat` itself. This handler
 * reads the `HttpOnly` cookie, opens the sockets server-side through
 * `lib/server/chat-relay.ts`, and writes what arrives down a `text/event-stream`
 * response. Same origin, so `connect-src 'self'` already allows it and the CSP
 * needs no change.
 *
 * ## It does not go through `guarded`/`unguarded`, and that is deliberate
 *
 * Those two exist to turn a failure into the shared `ErrorEnvelope` with its
 * status intact, and this route must do the opposite. A browser reconnects an
 * `EventSource` on **any** non-200, so answering 401 to a signed-out visitor
 * would produce a reconnect loop rather than an error somebody sees. Every
 * outcome here is a 200 that says what happened inside the stream and ends.
 *
 * No CSRF token either: this is a `GET` that mutates nothing, and `EventSource`
 * cannot set a header. What bounds it is the session cookie — no cookie, no
 * stream — and `SameSite=Lax`, which stops another origin's `EventSource`
 * carrying it.
 *
 * ## The stream is closed from three directions
 *
 * The browser navigating away (`request.signal`), the upstream socket dropping
 * (`onClose`), and an enqueue failing — which is how a connection that died
 * without an abort event is noticed. All three converge on one `finish()`, so
 * the sockets cannot outlive the response.
 *
 * ## `?scope=calls` (TASK-104b)
 *
 * `CallProvider`'s stream: the chat namespace alone, `call:incoming` and
 * `call:updated` only (`openRelay`'s `scope`). A ring is forwarded with the
 * caller's display name (`RelayedIncomingCall`), read here because the browser
 * has no other way to name who is ringing without a request of its own. The
 * read is asynchronous, so call frames are written **in arrival order** through
 * one chain: a ring that is cancelled at once must not reach the browser after
 * its own `ended`.
 */

import { CallSchema } from '@jeiger/contracts';

import { forwardedFromHeaders } from '@/lib/server/bff';
import { callerName } from '@/lib/server/calls';
import { openRelay, RELAY_EVENTS, type RelayFrame } from '@/lib/server/chat-relay';
import { accessToken } from '@/lib/server/session';
import { encodeComment, encodeFrame, SSE_HEADERS } from '@/lib/sse';

/**
 * How often to write a comment nobody sees.
 *
 * Under the 60 seconds most proxies use as an idle read timeout and under the
 * 30 some CDNs use. It is not a heartbeat the client interprets — `EventSource`
 * has its own reconnection — it is what stops an intermediary deciding an idle
 * connection is a dead one.
 */
const KEEPALIVE_MS = 20_000;

/** What a browser waits before reconnecting after a close. */
const RETRY_MS = 3_000;

export async function GET(request: Request): Promise<Response> {
  // A failure to read the cookie is a signed-out stream, not a 500: the only
  // thing this route can usefully do without a token is say so.
  const token = await accessToken().catch(() => undefined);
  const search = new URL(request.url).searchParams;
  const scope = search.get('scope') === 'calls' ? 'calls' : 'chat';
  const conversationId =
    scope === 'calls' ? undefined : (search.get('conversationId') ?? undefined);
  // Read while the request is still in scope; the stream outlives it.
  const forward = scope === 'calls' ? await forwardedFromHeaders() : undefined;

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let finished = false;
      let keepAlive: ReturnType<typeof setInterval> | undefined;
      let relay: { close(): void } | undefined;

      const finish = (): void => {
        if (finished) return;
        finished = true;
        if (keepAlive !== undefined) clearInterval(keepAlive);
        relay?.close();
        try {
          controller.close();
        } catch {
          // Already closed by the runtime when the client went away.
        }
      };

      /** Enqueue, and treat a closed controller as the stream ending. */
      const write = (chunk: string): void => {
        if (finished) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          finish();
        }
      };

      // The reconnect delay goes first, so it applies even to a stream that
      // ends immediately.
      write(encodeFrame({ event: RELAY_EVENTS.open, data: null, retry: RETRY_MS }));

      if (token === undefined) {
        write(encodeFrame({ event: RELAY_EVENTS.closed, data: { reason: 'unauthenticated' } }));
        finish();
        return;
      }

      /** Call frames, in arrival order, a ring carrying its caller's name. */
      const writeCall = async (frame: RelayFrame): Promise<void> => {
        if (frame.event !== RELAY_EVENTS.callIncoming || forward === undefined) {
          write(encodeFrame({ event: frame.event, data: frame.data }));
          return;
        }
        const call = CallSchema.safeParse(frame.data);
        if (!call.success) return;
        const name =
          call.data.callerId === null ? null : await callerName(token, forward, call.data.callerId);
        write(encodeFrame({ event: frame.event, data: { call: call.data, callerName: name } }));
      };
      let calls: Promise<void> = Promise.resolve();
      const relayCall = (frame: RelayFrame): void => {
        calls = calls.then(() => writeCall(frame));
      };

      relay = openRelay({
        accessToken: token,
        scope,
        conversationId,
        onEvent: (frame) => {
          if (scope === 'calls' && frame.event !== RELAY_EVENTS.open) {
            relayCall(frame);
            return;
          }
          write(encodeFrame({ event: frame.event, data: frame.data }));
        },
        onClose: () => {
          write(encodeFrame({ event: RELAY_EVENTS.closed, data: { reason: 'upstream' } }));
          finish();
        },
      });

      keepAlive = setInterval(() => {
        write(encodeComment('keep-alive'));
      }, KEEPALIVE_MS);

      // The browser navigated away or closed the tab.
      request.signal.addEventListener('abort', finish, { once: true });
    },
  });

  return new Response(stream, { status: 200, headers: SSE_HEADERS });
}
