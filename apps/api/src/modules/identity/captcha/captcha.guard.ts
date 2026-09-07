/**
 * `@RequiresCaptcha('registration')` and the guard behind it (`AUTH-4`).
 *
 * A guard rather than a line in each service, for the same reason `@Requires()`
 * (PDD §6) is one: the requirement is a property of the *route*, it has to be
 * visible in the controller next to `@Public()` and `@AuthThrottle()`, and a
 * guard cannot be forgotten halfway down a service method. The decorator names
 * the action; whether that action actually demands a solution is
 * `security.captcha_required_on`, so turning the check on for `login` is a
 * config write and not a code change.
 *
 * **The token is read from the body, and from a header as a fallback.** Every
 * vendor's widget hands the page a form value, so the body is the natural
 * place — but a `GET` has no body, and a client that would rather not put the
 * token in its payload can send `x-captcha-token`. Both are read; neither is
 * trusted for anything except being handed to the provider.
 *
 * The guard runs **after** `JwtAuthGuard` (declaration order in
 * `app.module.ts` puts the two global guards first), which is the right way
 * round: an unauthenticated request to a protected route should cost a 401, not
 * a round trip to Cloudflare.
 */

import {
  Injectable,
  SetMetadata,
  type CanActivate,
  type CustomDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { CaptchaAction } from '@jeiger/contracts';

import { rethrowAsHttp } from '../auth-error.mapper.js';
import { CaptchaService } from './captcha.service.js';

export const CAPTCHA_ACTION_KEY = 'jeiger:captcha:action';

/** Declare which catalogued action this route counts as. */
export const RequiresCaptcha = (action: CaptchaAction): CustomDecorator =>
  SetMetadata(CAPTCHA_ACTION_KEY, action);

/** The slice of the request the guard reads. */
interface CaptchaRequest {
  body?: { captchaToken?: unknown } | undefined;
  headers: Record<string, string | string[] | undefined>;
  ip?: string | undefined;
}

@Injectable()
export class CaptchaGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly captcha: CaptchaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const action = this.reflector.getAllAndOverride<CaptchaAction | undefined>(CAPTCHA_ACTION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (action === undefined) return true;

    const request = context.switchToHttp().getRequest<CaptchaRequest>();

    try {
      await this.captcha.assertSatisfied(action, tokenFrom(request), request.ip);
    } catch (error) {
      // Mapped here rather than left to the global filter so the client gets
      // the same 400-with-a-reason shape every other identity refusal uses.
      rethrowAsHttp(error);
    }
    return true;
  }
}

function tokenFrom(request: CaptchaRequest): string | undefined {
  const fromBody = request.body?.captchaToken;
  if (typeof fromBody === 'string' && fromBody.length > 0) return fromBody;

  const fromHeader = request.headers['x-captcha-token'];
  // An array is a duplicated header — refused rather than picked from, for the
  // reason `bearerToken` refuses one: choosing between two is how a proxy and
  // an application come to disagree about what was sent.
  return typeof fromHeader === 'string' && fromHeader.length > 0 ? fromHeader : undefined;
}
