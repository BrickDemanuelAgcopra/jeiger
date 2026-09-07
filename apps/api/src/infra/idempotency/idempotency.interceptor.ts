/**
 * `Idempotency-Key` handling for every mutating request.
 *
 * The problem it solves is specific: a client whose connection drops after the
 * server charged a card but before the response arrived has no way to tell a
 * failed request from a successful one, and retrying is the only thing it can
 * do. Without this, the retry charges again.
 *
 * The protocol, which follows the shape Stripe and the IETF `Idempotency-Key`
 * draft use:
 *
 *  - The first request with a key reserves it (`SET NX`) and runs.
 *  - A second request with the *same key and the same request* gets the stored
 *    response, with `Idempotent-Replay: true`, and the handler never runs.
 *  - A second request with the same key but a *different* request is a client
 *    bug and gets 409 `idempotency_conflict` — answering it with the first
 *    response would silently discard it.
 *  - A second request arriving while the first is still running gets the same
 *    409: the outcome is genuinely not known yet, and guessing either way is
 *    worse than telling the client to retry.
 *
 * Only successful responses are stored. A cached 500 would make a transient
 * failure permanent for 24 hours, so an error releases the reservation and the
 * next attempt starts clean.
 */

import {
  Injectable,
  Logger,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { Observable, from, of, tap } from 'rxjs';
import { catchError, switchMap } from 'rxjs/operators';

import { IdempotencyConflictException } from '../../common/exceptions/idempotency-conflict.exception.js';
import { ValidationFailedException } from '../../common/exceptions/validation-failed.exception.js';
import { InjectRedis } from '../redis/redis.decorators.js';
import type { RedisKeyValue } from '../redis/redis.types.js';
import { REQUIRES_IDEMPOTENCY_KEY } from './idempotency.decorator.js';
import {
  IDEMPOTENCY_KEY_PATTERN,
  IDEMPOTENCY_TTL_SECONDS,
  IdempotencyRecordSchema,
  MAX_REPLAYABLE_BODY_BYTES,
  idempotencyRedisKey,
  requestFingerprint,
  type IdempotencyRecord,
} from './idempotency.record.js';

export const IDEMPOTENCY_HEADER = 'idempotency-key';
/** Tells a client its request was answered from the store, not re-executed. */
export const IDEMPOTENT_REPLAY_HEADER = 'Idempotent-Replay';

/** GET and HEAD are already idempotent; OPTIONS never reaches a handler. */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** A request carrying whatever the auth guard attached (real JWT claims from P10). */
interface AuthenticatedRequest extends Request {
  user?: { sub?: string; id?: string };
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);

  constructor(
    @InjectRedis('cache') private readonly redis: RedisKeyValue,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();

    const http = context.switchToHttp();
    const request = http.getRequest<AuthenticatedRequest>();
    const response = http.getResponse<Response>();

    const required = this.reflector.getAllAndOverride<boolean>(REQUIRES_IDEMPOTENCY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const key = headerValue(request, IDEMPOTENCY_HEADER);

    if (!MUTATING_METHODS.has(request.method.toUpperCase())) return next.handle();

    if (key === undefined) {
      if (required) {
        throw new ValidationFailedException([
          {
            path: IDEMPOTENCY_HEADER,
            code: 'required',
            message: 'This endpoint requires an Idempotency-Key header.',
          },
        ]);
      }
      return next.handle();
    }

    if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
      throw new ValidationFailedException([
        {
          path: IDEMPOTENCY_HEADER,
          code: 'invalid',
          message:
            'An Idempotency-Key must be 8-255 characters of letters, digits, "_", "-", "." or ":".',
        },
      ]);
    }

    return from(this.reserve(request, key)).pipe(
      switchMap((outcome) => {
        if (outcome.kind === 'replay') {
          response.setHeader(IDEMPOTENT_REPLAY_HEADER, 'true');
          response.status(outcome.status);
          return of(outcome.body);
        }
        return this.runAndStore(next, response, outcome.redisKey, outcome.fingerprint);
      }),
    );
  }

  /**
   * Claims the key, or reports what the existing record says.
   *
   * @throws {IdempotencyConflictException} when the key is in use for a
   * different request, or the first attempt has not finished.
   */
  private async reserve(
    request: AuthenticatedRequest,
    key: string,
  ): Promise<
    | { kind: 'claimed'; redisKey: string; fingerprint: string }
    | { kind: 'replay'; status: number; body: unknown }
  > {
    const subject = request.user?.sub ?? request.user?.id ?? 'anon';
    const redisKey = idempotencyRedisKey(subject, key);
    const fingerprint = requestFingerprint(
      request.method,
      // `originalUrl` rather than `url`: the latter has the global prefix
      // stripped, so two routes could fingerprint identically.
      request.originalUrl,
      request.body,
    );

    const claimed = await this.redis.set(
      redisKey,
      JSON.stringify({ state: 'in_progress', fingerprint } satisfies IdempotencyRecord),
      'EX',
      IDEMPOTENCY_TTL_SECONDS,
      'NX',
    );
    if (claimed === 'OK') return { kind: 'claimed', redisKey, fingerprint };

    const record = await this.readRecord(redisKey);
    // A record that expired between the SET NX and the GET, or one written by
    // an older format. Running the handler is the safe fallback: at worst the
    // caller loses replay protection it would not have had a second later.
    if (!record) return { kind: 'claimed', redisKey, fingerprint };

    if (record.fingerprint !== fingerprint) {
      throw new IdempotencyConflictException(
        'This Idempotency-Key was already used for a different request.',
      );
    }

    if (record.state === 'in_progress') {
      throw new IdempotencyConflictException(
        'A request with this Idempotency-Key is still in progress. Retry shortly.',
      );
    }

    if (record.body === null) {
      throw new IdempotencyConflictException(
        'This request already succeeded, but its response was too large to replay.',
      );
    }

    return { kind: 'replay', status: record.status, body: JSON.parse(record.body) as unknown };
  }

  /** Runs the handler, then stores its response — or releases the key on failure. */
  private runAndStore(
    next: CallHandler,
    response: Response,
    redisKey: string,
    fingerprint: string,
  ): Observable<unknown> {
    return next.handle().pipe(
      tap({
        next: (body: unknown) => {
          void this.storeResult(redisKey, fingerprint, response.statusCode, body);
        },
      }),
      catchError((error: unknown) => {
        // Releasing rather than caching the failure: a cached 500 would make a
        // transient fault permanent for a day, and a cached 400 would hide the
        // client's own fix.
        void this.release(redisKey);
        throw error;
      }),
    );
  }

  private async storeResult(
    redisKey: string,
    fingerprint: string,
    status: number,
    body: unknown,
  ): Promise<void> {
    const serialised = JSON.stringify(body ?? null);
    const oversized = Buffer.byteLength(serialised, 'utf8') > MAX_REPLAYABLE_BODY_BYTES;

    if (oversized) {
      this.logger.warn(
        `Response for ${redisKey} exceeds ${MAX_REPLAYABLE_BODY_BYTES} bytes and will not be replayable.`,
      );
    }

    const record: IdempotencyRecord = {
      state: 'completed',
      fingerprint,
      status,
      body: oversized ? null : serialised,
    };

    try {
      await this.redis.set(redisKey, JSON.stringify(record), 'EX', IDEMPOTENCY_TTL_SECONDS);
    } catch (error) {
      // The response has already been produced; losing the record costs replay
      // protection on a retry, not correctness of this request.
      this.logger.warn(
        `Could not store the idempotency record for ${redisKey}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async release(redisKey: string): Promise<void> {
    try {
      await this.redis.del(redisKey);
    } catch {
      // The reservation expires on its own; a failed DEL only means the client
      // waits out the TTL before it can reuse that exact key.
    }
  }

  private async readRecord(redisKey: string): Promise<IdempotencyRecord | undefined> {
    const raw = await this.redis.get(redisKey);
    if (raw === null) return undefined;

    try {
      const parsed = IdempotencyRecordSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }
}

/** Express lower-cases header names; a repeated header arrives as an array. */
function headerValue(request: Request, name: string): string | undefined {
  const value = request.headers[name];
  if (typeof value === 'string') return value.trim() || undefined;
  if (Array.isArray(value)) return value[0]?.trim() || undefined;
  return undefined;
}
