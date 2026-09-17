/**
 * `@ServiceToken()` — a route only another JEIGER deployable may call
 * (P58, ADR-066).
 *
 * `apps/game` (P59) is a server, not a person. It has no account, so
 * `JwtAuthGuard` has nothing to authenticate, and it needs to tell the API
 * things no user may say — "this cycle's window closed", "the fleet is alive".
 * PDD §9.2 makes the API the source of truth and the room a view over it, which
 * only works if the room can write back.
 *
 * ## A shared secret, and why that is the right shape here
 *
 * The room JWT is asymmetric because its verifier must not be able to mint one.
 * This is the opposite situation: there are exactly two parties, both are ours,
 * both are deployed from the same chart with the same sealed secrets, and the
 * credential proves *which service* is calling rather than carrying claims
 * anybody reasons about. A signed assertion would add a key to rotate and a
 * verification path to get wrong, for no property this does not already have.
 *
 * It is compared in **constant time**, and a missing or short secret refuses
 * every request rather than accepting any — an environment that forgot
 * `GAME_SERVICE_TOKEN` should have a closed door, not an open one.
 *
 * ## It is not authentication, and it says so
 *
 * A service-token route carries `@Public()` as well, because there is no
 * `Principal` to put on the request. The `@Requires` sweep therefore sees a
 * mutating route with no capability, and waives it under its own reason —
 * `service-token` — which asserts both decorators are present. A route that
 * dropped `@ServiceToken()` while keeping `@Public()` would fail that sweep
 * rather than quietly opening to the internet.
 */

import { createHash, timingSafeEqual } from 'node:crypto';

import {
  Injectable,
  SetMetadata,
  UnauthorizedException,
  type CanActivate,
  type CustomDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GAME_SERVICE_TOKEN_HEADER } from '@jeiger/contracts';

import { EnvService } from '../../env/env.service.js';

export const SERVICE_TOKEN_KEY = 'jeiger:serviceToken';

/** Which service is allowed. One today; the metadata is the extension point. */
export type ServiceCaller = 'game';

export const ServiceToken = (caller: ServiceCaller = 'game'): CustomDecorator<string> =>
  SetMetadata(SERVICE_TOKEN_KEY, caller);

/**
 * The header the caller presents. Not `Authorization`: this is not a user.
 * Spelled once, in contracts, because `apps/game` sends it (P59).
 */
export const SERVICE_TOKEN_HEADER = GAME_SERVICE_TOKEN_HEADER;

@Injectable()
export class ServiceTokenGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly env: EnvService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const caller = this.reflector.getAllAndOverride<ServiceCaller | undefined>(SERVICE_TOKEN_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    // Not a service route: this guard has no opinion.
    if (caller === undefined) return true;

    const expected = this.env.optional('GAME_SERVICE_TOKEN') ?? '';
    if (expected.length === 0) {
      throw new UnauthorizedException('This deployment accepts no service calls.');
    }

    const request = context.switchToHttp().getRequest<{ headers?: Record<string, unknown> }>();
    const presented = request.headers?.[SERVICE_TOKEN_HEADER];
    if (typeof presented !== 'string' || !equal(presented, expected)) {
      throw new UnauthorizedException('Service token is not valid.');
    }
    return true;
  }
}

/**
 * Constant-time comparison that does not leak the length either.
 *
 * `timingSafeEqual` throws on a length mismatch, which would itself be an
 * oracle, so both sides are hashed to a fixed width first. The cost is one
 * digest per request on a route called a handful of times a minute.
 */
function equal(presented: string, expected: string): boolean {
  const a = digest(presented);
  const b = digest(expected);
  return timingSafeEqual(a, b);
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}
