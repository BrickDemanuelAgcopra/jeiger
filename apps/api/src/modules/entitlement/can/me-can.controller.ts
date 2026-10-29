/**
 * `GET /api/v1/me/can?keys=…` — the batch gate every JEIGER surface renders
 * from (`PLAN-2`, PDD §6, §14).
 *
 * PDD §6 requires that the client gate and the API guard return **the same
 * `Decision`**, and this endpoint is how that is arranged: it is the same
 * `EntitlementResolver` `@Requires()` runs, called with `consume: false`. A
 * screen therefore cannot show a button the mutation behind it will refuse, and
 * cannot hide one the mutation would have allowed.
 *
 * **It never consumes.** A dashboard resolves a dozen capabilities on every
 * render; spending a SuperSwipe to decide whether to grey out a button would be
 * absurd. `canAll` does not take the option, so this is a property of the
 * method rather than of the call site.
 *
 * **Batch, not one endpoint per key.** A page with twenty gated controls is
 * twenty round trips otherwise, on first paint, before anything is drawn. The
 * 50-key ceiling is the same number `CanQuerySchema` states, so the client SDK
 * chunks against exactly what the server accepts.
 *
 * **It is authenticated.** Unlike `/flags/evaluate`, which is `@Public()`
 * because the masonry home feed is the landing page for signed-out visitors,
 * every answer here depends on who is asking: the plans they hold, the roles
 * they carry, the allowance they have left. An anonymous caller's answer would
 * be "denied, plan" for everything, which is a response not worth an endpoint.
 *
 * **`businessId` gives a dashboard the route's answer** (ADR-176 §3). A key is
 * answered for that business — the owner's plans, the listing's categories —
 * only when the caller holds there the scoped permission the key's business
 * routes require (`BUSINESS_KEY_PERMISSIONS`). For every other key, and for a
 * caller without that permission, the parameter changes nothing: one
 * business's purchases are not readable by naming its id.
 */

import { Controller, Get, Inject, Logger, Optional, Query, Req } from '@nestjs/common';
import { isFeatureKey, type Decision, type FeatureKey } from '@jeiger/contracts';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { RbacService } from '../../config/rbac/rbac.service.js';
import {
  BUSINESS_KEY_PERMISSIONS,
  BUSINESS_SUBJECTS,
  type BusinessSubjectFacts,
  type BusinessSubjectsPort,
} from './business-subject.js';
import { buildEntitlementContext, type EntitlementContext } from './entitlement-context.js';
import { EntitlementResolver } from './entitlement-resolver.service.js';
import { CanQueryDto, CanResponseDto } from './dto/can.dto.js';
import type { GatedRequest } from './requires.guard.js';

@ApiTags('entitlement')
@ApiBearerAuth()
@Controller({ path: 'me', version: '1' })
export class MeCanController {
  private readonly logger = new Logger(MeCanController.name);

  /**
   * @param subjects `@Optional()`: a root without `BusinessModule` serves no
   * dashboard, and there `businessId` is ignored rather than failing the boot.
   */
  constructor(
    private readonly resolver: EntitlementResolver,
    private readonly rbac: RbacService,
    @Optional() @Inject(BUSINESS_SUBJECTS) private readonly subjects?: BusinessSubjectsPort,
  ) {}

  @Get('can')
  @ApiOperation({
    summary: 'Resolve capabilities for the caller, for UI gating.',
    description:
      'Runs the PDD §6 pipeline — flag, geo, mode, plan, role, quota — for each requested key ' +
      'and returns the same Decision the API guard would. It never consumes a quota: the ' +
      'remaining allowance is reported, not spent. A plan refusal carries the plan slug to ' +
      'offer; a quota refusal carries when the allowance refills.',
  })
  @ApiOkResponse({ type: CanResponseDto })
  @ApiUnauthorizedResponse({ description: 'No or invalid access token.' })
  async can(@Req() request: GatedRequest, @Query() query: CanQueryDto): Promise<CanResponseDto> {
    const caller = buildEntitlementContext(request);
    if (query.businessId === undefined) {
      return { decisions: await this.resolver.canAll(caller, query.keys) };
    }
    return { decisions: await this.forBusiness(caller, query.businessId, query.keys) };
  }

  /**
   * `canAll`, with the business's plans for each key the caller may act on
   * there. Sequential for the reason `canAll` is, and never consuming.
   */
  private async forBusiness(
    caller: EntitlementContext,
    businessId: string,
    keys: readonly FeatureKey[],
  ): Promise<Partial<Record<FeatureKey, Decision>>> {
    const decisions: Partial<Record<FeatureKey, Decision>> = {};
    let subject: BusinessSubjectFacts | undefined | null = null;

    for (const key of keys) {
      if (!isFeatureKey(key)) continue;
      let context = caller;
      // oxlint-disable-next-line no-await-in-loop -- one permission read per key, cached per user.
      if (await this.actsFor(caller, key, businessId)) {
        // oxlint-disable-next-line no-await-in-loop -- read once, on the first key that needs it.
        if (subject === null) subject = await this.subjectOf(businessId);
        if (subject !== undefined) {
          context = {
            ...caller,
            categoryIds: subject.categoryIds,
            planHolder: { userId: subject.ownerUserId },
          };
        }
      }
      // oxlint-disable-next-line no-await-in-loop -- see `canAll`.
      decisions[key] = await this.resolver.can(context, key, { consume: false });
    }
    return decisions;
  }

  /** Does the caller hold, at this business, a permission this key's routes require? */
  private async actsFor(
    caller: EntitlementContext,
    key: FeatureKey,
    businessId: string,
  ): Promise<boolean> {
    const permissions = BUSINESS_KEY_PERMISSIONS[key];
    if (caller.userId === undefined || permissions === undefined) return false;
    for (const permission of permissions) {
      // oxlint-disable-next-line no-await-in-loop -- the first grant is the answer.
      if (await this.rbac.can(caller.userId, permission, businessId)) return true;
    }
    return false;
  }

  /**
   * The listing's owner and categories. A listing that does not exist answers
   * as an ownerless one (refused at `plan`); a store that cannot answer leaves
   * the caller's own context, as the subject guard does.
   */
  private async subjectOf(businessId: string): Promise<BusinessSubjectFacts | undefined> {
    if (this.subjects === undefined) return undefined;
    try {
      return (await this.subjects.subjectOf(businessId)) ?? { ownerUserId: null, categoryIds: [] };
    } catch (error) {
      this.logger.debug?.(
        `could not resolve ${businessId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return undefined;
    }
  }
}
