/**
 * `request.categoryIds` — PDD §6 step 3's input, finally written (`TAX-4`).
 *
 * `entitlement-context.ts` has said since P14 that the field is *"attached by
 * the module that owns the subject once it has looked it up (P19), exactly as
 * `request.geo` is written by `GeoContextMiddleware`"*. This is that module and
 * this is that guard.
 *
 * ## Why a guard, and why at the controller
 *
 * Nest runs guards **global → controller → route**, and `@Requires()` attaches
 * `RequiresGuard` at the *route*. So a controller-level `@UseGuards` here is
 * the only attachment order that is guaranteed to run before the pipeline reads
 * the field. A middleware would also work in Express, but Nest binds middleware
 * by path pattern rather than by controller, and a listing route added to
 * another file later would silently miss it.
 *
 * ## It never refuses, and both failures deny anyway
 *
 * A listing it cannot find resolves to the **empty list**; a database it cannot
 * reach leaves the field **absent**. Both return `true`, and both are the
 * strict outcome rather than a lenient one: `CategoryEligibilityHook` reads
 * `context.categoryIds ?? []` and `evaluateCategoryEligibility` refuses an
 * empty path whenever the key has any rule at all, so empty and absent deny
 * identically. Refusing here as well would turn a missing listing into a 403 on
 * a route whose own handler is about to answer 404 — a worse error message for
 * the same decision.
 *
 * Empty rather than absent for a missing listing is a deliberate trade: telling
 * the two apart would cost a second query on every gated dashboard write to
 * distinguish two cases that already have one answer.
 *
 * ## It is emphatically not a query parameter
 *
 * The first rule of `entitlement-context.ts`: pipeline input comes from the
 * server. A caller who could name their own category could unlock a
 * category-gated capability by claiming to be a restaurant.
 *
 * ## It also writes the plan holder (ADR-176, TASK-198b)
 *
 * The same read gives the listing's owner, written as `request.planHolder`:
 * whose plans steps 4 and 6 read for a business-audience key. A missing listing
 * is `{ userId: null }` (no plans, so `plan`), and a database it cannot reach
 * leaves it absent with the categories, which keeps the caller's plans — a
 * consumer's plans hold no business key, so that denies at `plan` as well. One
 * query for both: every gated dashboard write pays for it.
 */

import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { UseGuards, applyDecorators } from '@nestjs/common';
import { Logger } from '@nestjs/common';

import type { PlanHolder } from '../entitlement/can/entitlement-context.js';
import { BusinessService } from './listing/business.service.js';

/** The route parameter this guard reads. */
export const BUSINESS_ID_PARAM = 'businessId';

/** The slice of the request it writes. */
interface CategoryContextRequest {
  params?: Record<string, string | undefined>;
  categoryIds?: readonly string[];
  planHolder?: PlanHolder;
}

@Injectable()
export class BusinessCategoryContextGuard implements CanActivate {
  private readonly logger = new Logger(BusinessCategoryContextGuard.name);

  constructor(private readonly businesses: BusinessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<CategoryContextRequest>();
    const businessId = request.params?.[BUSINESS_ID_PARAM];

    // Already written — a controller whose class and handler both attach this
    // runs it twice, and Nest concatenates rather than deduplicating guards.
    // The same double-attachment `RolesGuard` and `RequiresGuard` memoise for.
    if (businessId === undefined || request.categoryIds !== undefined) return true;

    try {
      const subject = await this.businesses.subjectOf(businessId);
      request.categoryIds = subject?.categoryIds ?? [];
      request.planHolder = {
        userId: subject?.ownerUserId ?? null,
        audience: 'business',
        // TASK-324 · this listing's own add-ons apply beside its owner's plans.
        // An unclaimed listing has no holder to read them beside, and names none.
        ...(subject?.ownerUserId == null ? {} : { businessId }),
      };
    } catch (error) {
      // Left absent, which denies exactly as the empty list does. See the header.
      this.logger.debug?.(
        `could not resolve categories for ${businessId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }

    return true;
  }
}

/**
 * Put the listing's categories and its owner on the request before anything
 * gated reads them.
 *
 * Applied **at the class**, so it runs before the route-level `RequiresGuard`
 * that `@Requires()` attaches. A controller with a `:businessId` parameter and
 * any `@Requires()` on it needs this; one without either does not.
 */
export const WithBusinessCategoryContext = (): ClassDecorator =>
  applyDecorators(UseGuards(BusinessCategoryContextGuard));
