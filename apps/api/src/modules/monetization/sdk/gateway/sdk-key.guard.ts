/**
 * `SdkKeyGuard` and `@SdkEngineRoute(engine)` — the engines' front door
 * (TASK-107c · ADR-172 §6).
 *
 * A licensee's server is not a person: it has no account and no session, so
 * every engine route is `@Public()` to the JWT guard and this guard is the
 * whole of its authentication (the public API's arrangement). It resolves the
 * caller (`SdkCallerResolver`), takes one unit of the licence's per-minute
 * limit and answers the rate headers. The meter runs after the handler
 * (`SdkMeterInterceptor`), so only a served call is counted (q1191).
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
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiSecurity,
  ApiServiceUnavailableResponse,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { SdkEngine } from '@jeiger/contracts';
import { tap, type Observable } from 'rxjs';

import { Public } from '../../../../common/decorators/public.decorator.js';
import { credentialOf } from '../../public-api/gateway/api-key.guard.js';
import { gatewayHttpException } from '../sdk.http.js';
import { SdkGatewayError, type SdkCaller } from '../sdk.types.js';
import { SdkCallerResolver } from './sdk-caller.resolver.js';
import { SdkMeterService } from './sdk-meter.service.js';
import { SdkRateLimiterService } from './sdk-rate-limiter.service.js';

export const SDK_ENGINE = 'jeiger:sdk:engine';

interface EngineRequest {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  sdkCaller?: SdkCaller;
}

interface EngineResponse {
  setHeader(name: string, value: string): void;
}

@Injectable()
export class SdkKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly callers: SdkCallerResolver,
    private readonly limiter: SdkRateLimiterService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const engine = this.reflector.getAllAndOverride<SdkEngine | undefined>(SDK_ENGINE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (engine === undefined) throw new Error('An SDK engine route names no engine.');
    const request = context.switchToHttp().getRequest<EngineRequest>();
    const response = context.switchToHttp().getResponse<EngineResponse>();
    const now = new Date();
    try {
      const caller = await this.callers.resolve(
        credentialOf(request.headers),
        request.ip,
        engine,
        now,
      );
      const limit = caller.licence.rateLimitPerMinute;
      try {
        const rate = await this.limiter.take(caller.licence.id, limit, now);
        setRateHeaders(response, rate.limit, rate.remaining, rate.resetsAt, now);
      } catch (error) {
        if (error instanceof SdkGatewayError && error.reason === 'rate_limited') {
          const resetsAt = new Date(String(error.details?.['resetsAt']));
          setRateHeaders(response, limit, 0, resetsAt, now);
          response.setHeader('Retry-After', String(secondsUntil(resetsAt, now)));
        }
        throw error;
      }
      request.sdkCaller = caller;
      return true;
    } catch (error) {
      if (error instanceof SdkGatewayError) throw gatewayHttpException(error);
      throw error;
    }
  }
}

/** Counts a served call — after the handler, so a refusal or a failure is never metered. */
@Injectable()
export class SdkMeterInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly meter: SdkMeterService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const engine = this.reflector.getAllAndOverride<SdkEngine | undefined>(SDK_ENGINE, [
      context.getHandler(),
      context.getClass(),
    ]);
    const caller = context.switchToHttp().getRequest<EngineRequest>().sdkCaller;
    return next.handle().pipe(
      tap(() => {
        if (caller !== undefined && engine !== undefined) {
          void this.meter.record(caller.licence.id, engine);
        }
      }),
    );
  }
}

/**
 * `SkipThrottle()`: the platform's per-address bucket would cap a licence below
 * its own limit whenever a licensee calls from one server — the licence's
 * limiter replaces it here.
 */
export const SdkEngineRoute = (engine: SdkEngine): MethodDecorator =>
  applyDecorators(
    Public(),
    SkipThrottle(),
    SetMetadata(SDK_ENGINE, engine),
    UseGuards(SdkKeyGuard),
    UseInterceptors(SdkMeterInterceptor),
    ApiSecurity('apiKey'),
    ApiBadRequestResponse({
      description: '`invalid`: the input is not one the engine takes (`fieldErrors`). Not metered.',
    }),
    ApiUnauthorizedResponse({
      description:
        '`invalid_credential`: no SDK licence key, or one that is unknown or revoked. Send a `jsk_` key in ' +
        '`x-jeiger-api-key` or as `Authorization: Bearer`.',
    }),
    ApiForbiddenResponse({
      description:
        '`details.reason`: `flag` (SDK licensing is switched off), `licence_not_in_force`, ' +
        '`licensee_not_active`, `engine_not_licensed` or `address_not_allowed`.',
    }),
    ApiTooManyRequestsResponse({
      description:
        '`rate_limited`: the licence’s per-minute limit. `details.resetsAt` and `Retry-After` say when it lifts.',
    }),
    ApiServiceUnavailableResponse({
      description: '`unmetered`: the call could not be counted, so it was not served.',
    }),
  );

/** The caller `SdkKeyGuard` resolved. */
export const CurrentSdkCaller = createParamDecorator(
  (_: unknown, context: ExecutionContext): SdkCaller => {
    const caller = context.switchToHttp().getRequest<EngineRequest>().sdkCaller;
    if (caller === undefined) {
      throw gatewayHttpException(
        new SdkGatewayError('invalid_credential', 'This request carries no SDK licence key.'),
      );
    }
    return caller;
  },
);

function setRateHeaders(
  response: EngineResponse,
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
