/**
 * The global authentication guard (P10 · TASK-010; placeholder since P04).
 *
 * Registered as an `APP_GUARD` in `app.module.ts`, after the throttler, so
 * every route is closed unless it carries `@Public()` — deny-by-default,
 * CLAUDE.md, Security. That posture has been in place since P04 with a guard
 * that refused everything; what changes here is that a valid bearer token now
 * gets through.
 *
 * **All it does is verify and attach.** The work — signature, revocation
 * marker, account state — is `IdentityService.authenticate()`, so the guard is
 * a thin adapter between HTTP and a service that a worker or a WebSocket
 * gateway (P24) can call the same way. The guard has no repository and no
 * knowledge of tokens beyond where to find one in a header.
 *
 * **Every failure is the same 401.** Bad signature, expired, revoked session,
 * suspended account and unknown user are told apart in the log and nowhere
 * else. Distinguishing them for the caller hands an attacker a progress
 * indicator: "expired" means the forgery was structurally valid, "revoked"
 * confirms the session id was real.
 *
 * **`request.user` is a `Principal`.** Its shape is the union of what the
 * readers written before this prompt already expect — `AdminGuard`'s
 * `user.roles`, `buildFlagContext`'s `user.id`/`user.userType`,
 * `current-user.ts`'s `user.id` — so those three files start working with no
 * change to any of them. `roles` is empty until P13, which means every
 * `@AdminOnly()` route still answers 403 rather than opening the moment
 * authentication began working.
 */

import {
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { ActiveUsersService } from '../../modules/analytics/active-users.service.js';
import { IdentityService } from '../../modules/identity/identity.service.js';
import type { Principal } from '../../modules/identity/identity.types.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';

/** The slice of the request this guard reads and writes. */
interface AuthenticatableRequest {
  headers: Record<string, string | string[] | undefined>;
  user?: Principal;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly logger = new Logger(JwtAuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly identity: IdentityService,
    // P89: the active-account count (§34 DAU/WAU/MAU). Optional so a
    // composition root without `AnalyticsModule` still resolves the guard.
    @Optional() private readonly activeUsers?: ActiveUsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatableRequest>();
    const token = bearerToken(request.headers.authorization);

    if (this.isPublic(context)) {
      // A public route still gets a principal when the caller supplied a valid
      // token. `/flags/evaluate` is the reason: it is `@Public()` and its
      // targeting is far better when it knows who is asking. An *invalid* token
      // on a public route is ignored rather than refused — the route said it
      // does not require authentication, and failing it here would make that a
      // lie.
      if (token !== undefined) {
        try {
          request.user = await this.identity.authenticate(token);
          this.countActive(request.user);
        } catch {
          // Deliberately silent: a public route with a stale token is the
          // ordinary case of a client whose session lapsed while browsing.
        }
      }
      return true;
    }

    if (token === undefined) throw new UnauthorizedException('Authentication is required.');

    try {
      request.user = await this.identity.authenticate(token);
      this.countActive(request.user);
      return true;
    } catch (error) {
      this.logger.debug(
        `rejected a bearer token: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw new UnauthorizedException('Authentication is required.');
    }
  }

  /**
   * An authenticated request is the account being active today — unless an
   * administrator is acting as it. Fire-and-forget: `touch` never throws and
   * never waits on Redis.
   */
  private countActive(principal: Principal): void {
    if (principal.impersonatedBy !== null) return;
    this.activeUsers?.touch(principal.id);
  }

  private isPublic(context: ExecutionContext): boolean {
    return (
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) === true
    );
  }
}

/**
 * The token out of an `Authorization: Bearer <token>` header.
 *
 * The scheme is compared case-insensitively (RFC 7235 makes it so) but the
 * token is taken verbatim. A header array — which Express produces for a
 * duplicated header — yields `undefined` rather than picking one: two
 * `Authorization` headers is not a request any legitimate client sends, and
 * choosing between them is how a proxy and an application come to disagree
 * about who is calling.
 */
export function bearerToken(header: string | string[] | undefined): string | undefined {
  if (typeof header !== 'string') return undefined;

  const separator = header.indexOf(' ');
  if (separator === -1) return undefined;
  if (header.slice(0, separator).toLowerCase() !== 'bearer') return undefined;

  const token = header.slice(separator + 1).trim();
  return token.length === 0 ? undefined : token;
}
