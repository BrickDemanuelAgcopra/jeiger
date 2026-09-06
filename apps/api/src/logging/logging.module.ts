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
 *  - **redaction.** {@link REDACT_PATHS}, applied by pino before serialisation.
 */

import { randomUUID } from 'node:crypto';

import { Module, RequestMethod } from '@nestjs/common';
import type { Request, Response } from 'express';
import { LoggerModule } from 'nestjs-pino';

import { EnvService } from '../env/env.service.js';
import { REDACT_CENSOR, REDACT_PATHS } from './redaction.js';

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
