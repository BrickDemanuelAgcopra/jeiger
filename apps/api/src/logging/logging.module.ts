/**
 * Structured logging (CLAUDE.md: "pino JSON logs with PII redaction").
 *
 * `nestjs-pino` replaces Nest's own logger, so a framework line and an
 * application line are the same JSON shape and both carry the request context.
 *
 * Three properties matter downstream:
 *  - **request id.** Taken from an inbound `x-request-id` when the caller
 *    supplied a sane one, otherwise generated, and echoed on the response. It
 *    is what the error envelope's `requestId` refers to, so a user quoting an
 *    id from a failed request is enough to find the line.
 *  - **trace id.** `@opentelemetry/instrumentation-pino` stamps `trace_id` and
 *    `span_id` onto every line, so a log jumps to its span (PDD §17).
 *  - **redaction.** {@link REDACT_PATHS}, applied by pino before serialisation,
 *    plus `req`/`res` serialisers for the one thing a path expression cannot reach
 *    — a secret inside a URL string (`req.url`, `res.headers.location`). See
 *    {@link redactUrl}.
 */

import { randomUUID } from 'node:crypto';

import { Module, RequestMethod } from '@nestjs/common';
import type { Request, Response } from 'express';
import { LoggerModule } from 'nestjs-pino';
import type { StdSerializedResults } from 'pino-http';

import { EnvService } from '../env/env.service.js';
import { REDACT_CENSOR, REDACT_PATHS, redactUrl } from './redaction.js';

/**
 * pino-http's own request serialiser, with the query string redacted.
 *
 * `pino-http` wraps whatever is passed as `serializers.req` in
 * `wrapRequestSerializer`, which runs `stdSerializers.req` on the raw
 * `IncomingMessage` first and hands this function the RESULT (pino-std-serializers
 * 7.1.0: `customSerializer(reqSerializer(req))`). So this only redacts. Calling
 * `stdSerializers.req` again here, as it did until TASK-118, serialised the
 * serialised copy, which has no socket: every line lost `remoteAddress` and
 * `remotePort`. Mutated in place rather than spread: the standard serialiser
 * builds its result on a prototype, and spreading would drop whatever it left there.
 */
export const redactedRequestSerializer = (
  serialised: StdSerializedResults['req'],
): StdSerializedResults['req'] => {
  if (typeof serialised.url === 'string') serialised.url = redactUrl(serialised.url);
  return serialised;
};

/**
 * The same treatment for `res.headers.location`, which is the other place a URL
 * reaches a log line — and on a redirect back from an identity provider, or from an
 * invitation link, it is the place a URL is most likely to be carrying something.
 *
 * Symmetric with the request serialiser on purpose: closing one half of a leak and
 * leaving its twin open is how the `req.url` hole survived since P04. It receives
 * the serialised response too. Serialising that again read `headersSent` from a
 * copy that has none, and logged `"statusCode":null` on every line in prod and
 * staging, so no 4xx or 5xx was countable from the logs (TASK-118).
 */
export const redactedResponseSerializer = (
  serialised: StdSerializedResults['res'],
): StdSerializedResults['res'] => {
  const location = serialised.headers?.location;
  if (typeof location === 'string') {
    // REPLACED, not mutated. `res.getHeaders()` returns a shallow copy and would be
    // safe to edit, but the serialiser falls back to the legacy `res._headers` —
    // which is the response's own object, and editing that would change the header
    // actually sent to the client. A logger must never be able to do that.
    serialised.headers = { ...serialised.headers, location: redactUrl(location) };
  }
  return serialised;
};

/**
 * A caller-supplied request id is echoed back and lands in logs, so it is only
 * accepted when it cannot be used to inject anything: printable ASCII, bounded.
 */
const SAFE_REQUEST_ID = /^[\w.:-]{8,128}$/u;

@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [EnvService],
      useFactory: (env: EnvService) => ({
        pinoHttp: {
          level: env.get('LOG_LEVEL'),
          redact: { paths: [...REDACT_PATHS], censor: REDACT_CENSOR },
          serializers: { req: redactedRequestSerializer, res: redactedResponseSerializer },
          genReqId: (request: Request, response: Response): string => {
            const inbound = request.headers['x-request-id'];
            const id =
              typeof inbound === 'string' && SAFE_REQUEST_ID.test(inbound) ? inbound : randomUUID();
            response.setHeader('x-request-id', id);
            return id;
          },
          // Human-readable while developing; one JSON object per line
          // everywhere else, because that is what the collector and Loki
          // parse. Gated on `development` rather than "not production" so a
          // test run does not spawn a pino-pretty worker thread per app.
          ...(env.get('NODE_ENV') === 'development'
            ? { transport: { target: 'pino-pretty', options: { singleLine: true } } }
            : {}),
        },
        // Liveness and readiness are polled every few seconds forever; logging
        // them drowns real traffic. The request context is still attached, so
        // anything the handler itself logs is unaffected.
        exclude: [{ path: 'api/v1/health/{*rest}', method: RequestMethod.ALL }],
      }),
    }),
  ],
})
export class LoggingModule {}
