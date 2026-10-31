/**
 * `request.planHolder` for a request about an organization (ADR-176, TASK-198b).
 *
 * The organization twin of `BusinessCategoryContextGuard`: it reads the
 * `:organizationId` route parameter, looks the organization up once, and writes
 * its owner as the account whose plans steps 4 and 6 read for a
 * business-audience key (`enterprise.ads`, `enterprise.bulk`, `analytics.pro`
 * …). `LeadRoutingService` and `EnterpriseServingService` already resolve those
 * keys against `organizations.owner_user_id`; this is the route gate agreeing
 * with them.
 *
 * ## Why a guard, and why at the controller
 *
 * For the reason the business guard gives: Nest runs controller guards before
 * route guards, and `@Requires()` attaches `RequiresGuard` at the route, so a
 * class-level attachment is the one that is guaranteed to run first.
 *
 * ## It never refuses
 *
 * An unknown organization is `{ userId: null }`, so a business-audience key is
 * refused at `plan`, and the handler still answers its own 404. A store it
 * cannot reach leaves the field absent, which keeps the caller's plans; a
 * consumer's plans hold no business key, so that is refused at `plan` too.
 * Organizations have no categories, so nothing else is written.
 */

import {
  Inject,
  Injectable,
  Logger,
  UseGuards,
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';

import type { PlanHolder } from '../../entitlement/can/entitlement-context.js';
import {
  ORGANIZATION_LOCATIONS,
  type OrganizationLocationsPort,
} from './organization-locations.port.js';

/** The route parameter this guard reads. */
export const ORGANIZATION_ID_PARAM = 'organizationId';

/** The slice of the request it writes. */
interface OrganizationContextRequest {
  params?: Record<string, string | undefined>;
  planHolder?: PlanHolder;
}

@Injectable()
export class OrganizationContextGuard implements CanActivate {
  private readonly logger = new Logger(OrganizationContextGuard.name);

  constructor(
    @Inject(ORGANIZATION_LOCATIONS) private readonly organizations: OrganizationLocationsPort,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<OrganizationContextRequest>();
    const organizationId = request.params?.[ORGANIZATION_ID_PARAM];

    // Absent on `POST /organizations`, which has no subject yet; already
    // written when the guard is attached twice.
    if (organizationId === undefined || request.planHolder !== undefined) return true;

    try {
      const organization = await this.organizations.organizationOf(organizationId);
      request.planHolder = { userId: organization?.ownerUserId ?? null, audience: 'business' };
    } catch (error) {
      // Left absent. See the header.
      this.logger.debug?.(
        `could not resolve the owner of ${organizationId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }

    return true;
  }
}

/**
 * Put the organization's owner on the request before anything gated reads it.
 *
 * Applied **at the class**, like `@WithBusinessCategoryContext()`. A controller
 * with an `:organizationId` parameter and a business-audience `@Requires()` on
 * it needs this; `plan-holder-sweep.e2e.test.ts` holds every one to it.
 */
export const WithOrganizationContext = (): ClassDecorator =>
  applyDecorators(UseGuards(OrganizationContextGuard));
