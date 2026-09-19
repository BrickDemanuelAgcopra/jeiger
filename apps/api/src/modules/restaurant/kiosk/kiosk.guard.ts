/**
 * `KioskGuard` — a self check-in device, authenticated by its token (P81 ·
 * `RST-1`; feature map §22 row 4; ADR-089 §8).
 *
 * A kiosk is not a person: it has no account, no session and no refresh token,
 * so its routes are `@Public()` to the JWT guard and this guard is the whole of
 * their authentication. The token travels in `x-jeiger-kiosk-token` (never a
 * query string, never a cookie), is 256 bits, is stored only as its SHA-256,
 * and dies the moment the business revokes the kiosk. The header is in
 * `REDACT_PATHS`, so it is never in a log line.
 *
 * What a kiosk may *do* is still asked per request — `can('kiosk')` on the
 * business owner's plan, in `KioskService` — because a plan can lapse while a
 * tablet sits on a counter.
 */

import {
  Injectable,
  UnauthorizedException,
  createParamDecorator,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';

import type { RestaurantKioskRow } from '../entities/restaurant.entities.js';
import { KioskService } from './kiosk.service.js';

export const KIOSK_TOKEN_HEADER = 'x-jeiger-kiosk-token';

interface KioskRequest {
  headers: Record<string, string | string[] | undefined>;
  kiosk?: RestaurantKioskRow;
}

@Injectable()
export class KioskGuard implements CanActivate {
  constructor(private readonly kiosks: KioskService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<KioskRequest>();
    const header = request.headers[KIOSK_TOKEN_HEADER];
    const token = Array.isArray(header) ? undefined : header;
    const kiosk = await this.kiosks.authenticate(token);
    if (kiosk === null) throw new UnauthorizedException('This kiosk is not signed in.');
    request.kiosk = kiosk;
    return true;
  }
}

/** The kiosk `KioskGuard` authenticated. */
export const CurrentKiosk = createParamDecorator(
  (_: unknown, context: ExecutionContext): RestaurantKioskRow => {
    const kiosk = context.switchToHttp().getRequest<KioskRequest>().kiosk;
    if (kiosk === undefined) throw new UnauthorizedException('This kiosk is not signed in.');
    return kiosk;
  },
);
