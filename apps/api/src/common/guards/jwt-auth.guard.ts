/**
 * The global authentication guard — placeholder until P10.
 *
 * Real verification (OIDC, Ed25519-signed short-lived access tokens, rotating
 * refresh tokens with reuse detection, device binding) lands with the identity
 * module. What is *not* deferred is the posture: this guard is registered
 * globally now, so every route added between here and P10 is closed unless it
 * carries `@Public()`. Shipping the guard later would mean auditing every
 * controller written in between.
 *
 * It refuses every non-public request rather than waving them through, because
 * a placeholder that allows traffic is indistinguishable from a working guard
 * right up to the moment it matters.
 */

import {
  Injectable,
  Logger,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
  type OnModuleInit,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';

@Injectable()
export class JwtAuthGuard implements CanActivate, OnModuleInit {
  private readonly logger = new Logger(JwtAuthGuard.name);

  constructor(private readonly reflector: Reflector) {}

  onModuleInit(): void {
    // Said once at boot so the placeholder state is never invisible in a log.
    this.logger.warn(
      'JwtAuthGuard is a placeholder: token verification arrives in P10. ' +
        'Every route without @Public() is refused until then.',
    );
  }

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic === true) return true;

    throw new UnauthorizedException('Authentication is required.');
  }
}
