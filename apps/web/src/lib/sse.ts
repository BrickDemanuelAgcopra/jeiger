/**
 * Server-Sent Events, encoded.
 *
 * Pure and shared by the relay that writes frames and the tests that read them,
 * because the format has three rules that are easy to get subtly wrong and
 * whose failure mode is a stream that *looks* fine and silently drops events:
 *
 * 1. **A frame ends with a blank line.** `\n\n`, not `\n`. A frame without one
 *    is buffered by `EventSource` until the next arrives, so every event is
 *    delivered one event late — which looks like latency, not like a bug.
 *
 * 2. **A newline inside the data has to be re-prefixed.** `data:` is a *line*
 *    field, so a payload containing `\n` splits into fields the parser
 *    concatenates. JSON never contains a raw newline, but the payload here is
 *    not always ours: an error message relayed from upstream could.
 *
 * 3. **Comments keep the connection alive.** A line beginning `:` is ignored by
 *    the parser and is the only thing that can travel through a proxy that
 *    buffers until it sees bytes. Without one, an idle stream is indistinguish-
 *    able from a dead one to every intermediary between here and the browser.
 *
 * This module is not `server-only`: the encoding is the contract between the
 * route handler and the hook, and the unit tests import it directly.
 */

/** What a frame carries. `id` lets a browser resume with `Last-Event-ID`. */
export interface SseFrame {
  readonly event: string;
  readonly data: unknown;
  readonly id?: string;
  /** Milliseconds a browser should wait before reconnecting. */
  readonly retry?: number;
}

/** One frame, ready to enqueue. */
export function encodeFrame(frame: SseFrame): string {
  const lines: string[] = [];

  if (frame.id !== undefined) lines.push(`id: ${oneLine(frame.id)}`);
  if (frame.retry !== undefined) lines.push(`retry: ${String(Math.trunc(frame.retry))}`);
  lines.push(`event: ${oneLine(frame.event)}`);

  // Rule 2: every line of the payload gets its own `data:`.
  for (const line of JSON.stringify(frame.data ?? null).split('\n')) {
    lines.push(`data: ${line}`);
  }

  // Rule 1.
  return `${lines.join('\n')}\n\n`;
}

/** A keep-alive nobody sees. Rule 3. */
export function encodeComment(note: string): string {
  return `: ${oneLine(note)}\n\n`;
}

/**
 * The headers a streaming response needs.
 *
 * `X-Accel-Buffering: no` is not decoration: nginx buffers a proxied response
 * by default, which holds every frame until the buffer fills — turning a live
 * stream into a batch delivered minutes late, or never.
 */
export const SSE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-store, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
});

/** Strip anything that would end the field early. */
function oneLine(value: string): string {
  return value.replaceAll(/[\r\n]+/gu, ' ');
}
