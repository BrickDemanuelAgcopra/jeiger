/**
 * `EntitlementInterceptor` — attaches the `Decision` to the response, and
 * hands back a quota the handler failed to earn (`PLAN-2`, PDD §6).
 *
 * Attached by `@Requires()` alongside `RequiresGuard`, never on its own. It has
 * two jobs and the second is why it exists at all.
 *
 * ## 1. It compensates
 *
 * Step 6 of the pipeline spends an allowance, and the guard has to run it
 * *before* the handler — otherwise two concurrent requests on the last
 * remaining SuperSwipe both see one left and both proceed. So a handler that
 * throws has already been charged. This interceptor releases that unit on the
 * error path, which turns "the pipeline consumes" into "the pipeline consumes
 * for work that happened".
 *
 * It compensates on a **thrown** error only. A handler that returns a
 * business-level failure in its body has done its work and made its decision;
 * unpicking that would mean this interceptor had an opinion about response
 * shapes, which it must not.
 *
 * The release is best-effort and never replaces the original error. The failure
 * the client is being told about is the interesting one, and a Redis blip
 * during compensation costs one unit of allowance until the period rolls — not
 * a lost error.
 *
 * ## 2. It reports what is left
 *
 * On success the remaining allowance goes out as `X-Quota-*` headers, in the
 * shape `@nestjs/throttler` already uses for rate limits, so a client can
 * update "3 SuperSwipes left" from the response it already has rather than
 * calling `/me/can` again after every action. Headers rather than the body,
 * because the body belongs to the handler and a wrapper that reshaped it would
 * make `@Requires()` visible in every endpoint's contract.
 *
 * Nothing is emitted for an unmetered grant: a header saying `unlimited` is a
 * value a client has to special-case, and its absence already means "not
 * metered".
 */

import {
  Injectable,
  Logger,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { catchError, tap, throwError, type Observable } from 'rxjs';

import { EntitlementResolver } from './entitlement-resolver.service.js';
import {
  ENTITLEMENT_CONSUMED,
  ENTITLEMENT_DECISION,
  type GatedRequest,
} from './requires.guard.js';

/** The slice of the response this writes to. */
interface HeaderWriter {
  setHeader(name: string, value: string): void;
  headersSent?: boolean;
}

@Injectable()
export class EntitlementInterceptor implements NestInterceptor {
  private readonly logger = new Logger(EntitlementInterceptor.name);

  constructor(private readonly resolver: EntitlementResolver) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<GatedRequest>();

    return next.handle().pipe(
      tap(() => {
        this.report(request, http.getResponse<HeaderWriter>());
      }),
      catchError((error: unknown) => {
        // Fire-and-forget: the error is what the client is waiting for, and
        // making it wait on a compensating Redis write would trade a fast 400
        // for a slow one. `void` is explicit so the floating promise is a
        // decision rather than an oversight.
        void this.compensate(request);
        return throwError(() => error);
      }),
    );
  }

  private async compensate(request: GatedRequest): Promise<void> {
    const consumed = request[ENTITLEMENT_CONSUMED];
    if (consumed === undefined) return;

    // Cleared first, so a retried or re-entered pipeline cannot release the
    // same unit twice.
    request[ENTITLEMENT_CONSUMED] = undefined;

    try {
      await this.resolver.release(consumed);
    } catch (error) {
      this.logger.warn(
        `could not release the quota consumed for ${consumed.featureKey}; it will refill at the ` +
          `end of the period: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private report(request: GatedRequest, response: HeaderWriter): void {
    const decision = request[ENTITLEMENT_DECISION];
    if (decision === undefined || !decision.allowed) return;

    const entitlement = decision.entitlement;
    if (entitlement?.limit == null || entitlement.remaining === null) return;

    // A streamed or already-flushed response cannot take headers, and throwing
    // here would turn a successful request into a 500 over a courtesy header.
    if (response.headersSent === true) return;

    try {
      response.setHeader('X-Quota-Limit', String(entitlement.limit));
      response.setHeader('X-Quota-Remaining', String(entitlement.remaining));
      if (entitlement.resetsAt !== null) {
        response.setHeader('X-Quota-Reset', entitlement.resetsAt);
      }
    } catch {
      // Same reasoning as `headersSent`: a courtesy header is never worth a 500.
    }
  }
}
