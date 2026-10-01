/**
 * `ApiKeyGuard` and `@PublicApiRoute()` — the public API's front door (P91 ·
 * ADR-118 §6, §7).
 *
 * A third-party server is not a person: it has no account and no session, so
 * every public route is `@Public()` to the JWT guard and this guard is the
 * whole of its authentication — the `KioskGuard` arrangement (P81). It
 * resolves the caller (`ApiCallerResolver`), checks the route's scope, takes
 * one unit of the tier's per-minute limit, and answers the rate headers. The
 * meter runs after the handler (`MeterInterceptor`), so only a served call is
 * counted.
 *
 * P91b: a refusal by the rate limit is counted as the `rate_limited` detector
 * signal, and a served list call carrying a `cursor` as `paged` — never as a
 * billed call.
 *
 * `@PublicApiRoute(resource)` bundles all of it; `resource: null` is a route
 * that needs a caller but serves no resource (the tier's own OpenAPI document)
 * and is neither scoped nor metered.
 */

import {
  Injectable,
  SetMetadata,
  UseGuards,
  UseInterceptors,
  applyDecorators,
  createParamDecorator,
  type CallHandler,
  type CanActivate,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ApiForbiddenResponse,
  ApiResponse as ApiDocumentedResponse,
  ApiSecurity,
  ApiServiceUnavailableResponse,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PUBLIC_API_SCOPE_OF, type PublicApiResource } from '@jeiger/contracts';
import { tap, type Observable } from 'rxjs';

import { Public } from '../../../../common/decorators/public.decorator.js';
import { API_KEY_HEADER } from '../public-api.constants.js';
import { PublicApiRejectedError, toHttpException } from '../public-api.errors.js';
import type { ApiCaller } from '../public-api.types.js';
import { MeterService } from '../usage/meter.service.js';
import { ApiCallerResolver } from './api-caller.resolver.js';
import { RateLimiterService } from './rate-limiter.service.js';

export const PUBLIC_API_RESOURCE = 'jeiger:public-api:resource';

interface ApiRequest {
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
  ip?: string;
  apiCaller?: ApiCaller;
}

interface ApiResponse {
  setHeader(name: string, value: string): void;
}

/** The credential from `x-jeiger-api-key`, else a `Bearer` authorization. */
export function credentialOf(headers: ApiRequest['headers']): string | undefined {
  const header = headers[API_KEY_HEADER];
  if (typeof header === 'string' && header.length > 0) return header.trim();
  const authorization = headers['authorization'];
  if (typeof authorization !== 'string') return undefined;
  const match = /^Bearer\s+(\S+)$/iu.exec(authorization.trim());
  return match?.[1];
}

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly callers: ApiCallerResolver,
    private readonly limiter: RateLimiterService,
    private readonly meter: MeterService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ApiRequest>();
    const response = context.switchToHttp().getResponse<ApiResponse>();
    const resource = this.reflector.getAllAndOverride<PublicApiResource | null | undefined>(
      PUBLIC_API_RESOURCE,
      [context.getHandler(), context.getClass()],
    );
    try {
      const now = new Date();
      const { caller, deprecated } = await this.callers.resolve(
        credentialOf(request.headers),
        request.ip,
        now,
      );
      if (deprecated) response.setHeader('Deprecation', 'true');
      if (resource !== undefined && resource !== null) {
        const scope = PUBLIC_API_SCOPE_OF[resource];
        if (!caller.scopes.includes(scope)) {
          throw new PublicApiRejectedError('scope', `This credential does not hold ${scope}.`, {
            scope,
          });
        }
      }
      try {
        const rate = await this.limiter.take(
          caller.application.id,
          caller.plan.rateLimitPerMinute,
          now,
        );
        setRateHeaders(response, rate.limit, rate.remaining, rate.resetsAt, now);
      } catch (error) {
        if (error instanceof PublicApiRejectedError && error.reason === 'rate_limited') {
          const resetsAt = new Date(String(error.details?.['resetsAt']));
          setRateHeaders(response, caller.plan.rateLimitPerMinute, 0, resetsAt, now);
          response.setHeader('Retry-After', String(secondsUntil(resetsAt, now)));
          // P91b · the burst detector's signal; never awaited, never failing the answer.
          void this.meter.signal(caller.application.id, 'rate_limited', now);
        }
        throw error;
      }
      request.apiCaller = caller;
      return true;
    } catch (error) {
      if (error instanceof PublicApiRejectedError) throw toHttpException(error);
      throw error;
    }
  }
}

/** Counts a served call — after the handler, so a refusal or a failure is never billed. */
@Injectable()
export class MeterInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly meter: MeterService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const resource = this.reflector.getAllAndOverride<PublicApiResource | null | undefined>(
      PUBLIC_API_RESOURCE,
      [context.getHandler(), context.getClass()],
    );
    const request = context.switchToHttp().getRequest<ApiRequest>();
    const caller = request.apiCaller;
    const paged = isPagedRequest(request.query);
    return next.handle().pipe(
      tap(() => {
        if (caller !== undefined && resource !== undefined && resource !== null) {
          void this.meter.record(caller.application.id, resource);
          // P91b · the scrape detector's signal: a served page after the first.
          if (paged) void this.meter.signal(caller.application.id, 'paged');
        }
      }),
    );
  }
}

/** A list call that asked for a page after the first — the one shape a catalogue walk cannot avoid. */
export function isPagedRequest(query: Record<string, unknown> | undefined): boolean {
  const cursor = query?.['cursor'];
  return typeof cursor === 'string' && cursor.length > 0;
}

const NOT_AUTHENTICATED = {
  description:
    '`invalid_credential`: no credential, or one that is unknown, revoked or expired. Send a key in ' +
    '`x-jeiger-api-key`, or a key or OAuth access token as `Authorization: Bearer`.',
};

/**
 * `SkipThrottle()`: the platform's per-address bucket (300 a minute) would cap a
 * tier the business paid for below its own limit whenever an integration runs
 * from one server — the tier's limiter, per application, replaces it here.
 */
export const PublicApiRoute = (resource: PublicApiResource | null): MethodDecorator =>
  applyDecorators(
    Public(),
    SkipThrottle(),
    SetMetadata(PUBLIC_API_RESOURCE, resource),
    UseGuards(ApiKeyGuard),
    UseInterceptors(MeterInterceptor),
    ApiSecurity('apiKey'),
    ApiUnauthorizedResponse(NOT_AUTHENTICATED),
    ApiForbiddenResponse({
      description:
        '`details.reason`: `scope` (the credential lacks the route’s scope), `suspended`, ' +
        '`address_not_allowed`, `version_retired`, or `access_denied` (the owner’s plan — a business’s, or a network founder’s — no ' +
        'longer includes API access; `details.denied` is the `can()` step).',
    }),
    ApiDocumentedResponse({
      status: 402,
      description:
        '`past_due`: an invoice for this application could not be charged. Calls resume when it is paid.',
    }),
    ApiTooManyRequestsResponse({
      description:
        '`rate_limited`: the tier’s per-minute limit. `details.resetsAt` and `Retry-After` say when it lifts.',
    }),
    ApiServiceUnavailableResponse({
      description: 'The call could not be counted, so it was not served.',
    }),
  );

/** The caller `ApiKeyGuard` resolved. */
export const CurrentApiCaller = createParamDecorator(
  (_: unknown, context: ExecutionContext): ApiCaller => {
    const caller = context.switchToHttp().getRequest<ApiRequest>().apiCaller;
    if (caller === undefined) {
      throw toHttpException(
        new PublicApiRejectedError('invalid_credential', 'This request carries no API credential.'),
      );
    }
    return caller;
  },
);

function setRateHeaders(
  response: ApiResponse,
  limit: number,
  remaining: number,
  resetsAt: Date,
  now: Date,
): void {
  response.setHeader('RateLimit-Limit', String(limit));
  response.setHeader('RateLimit-Remaining', String(remaining));
  response.setHeader('RateLimit-Reset', String(secondsUntil(resetsAt, now)));
}

function secondsUntil(at: Date, now: Date): number {
  return Math.max(0, Math.ceil((at.getTime() - now.getTime()) / 1000));
}
