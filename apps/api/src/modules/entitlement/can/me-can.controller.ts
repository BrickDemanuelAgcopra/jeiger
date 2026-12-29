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
 *
 * **`groupId` and `networkId` do the same for the organizer console**
 * (ADR-177): an organizer-audience key is answered from the Primary
 * Organizer's or the founder's plans for a caller holding there the permission
 * the key's group or network routes require (`GROUP_KEY_PERMISSIONS`,
 * `NETWORK_KEY_PERMISSIONS`). One subject per request; naming two is a 400.
 */

import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Logger,
  Optional,
  Query,
  Req,
} from '@nestjs/common';
import {
  isFeatureKey,
  type Decision,
  type FeatureKey,
  type PermissionKey,
} from '@jeiger/contracts';
import {
  ApiBadRequestResponse,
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
import {
  GROUP_KEY_PERMISSIONS,
  NETWORK_KEY_PERMISSIONS,
  ORGANIZER_SUBJECTS,
  type OrganizerSubjectsPort,
} from './organizer-subject.js';
import { CanQueryDto, CanResponseDto } from './dto/can.dto.js';
import type { GatedRequest } from './requires.guard.js';

/** What a subject adds to the caller's context once the caller may act for it. */
type SubjectContext = Pick<EntitlementContext, 'categoryIds' | 'planHolder'>;

/** One subject of `GET /me/can`: where to check the caller, against which table, and its facts. */
interface SubjectQuery {
  readonly scopeId: string;
  readonly permissions: Readonly<Partial<Record<FeatureKey, readonly PermissionKey[]>>>;
  readonly load: () => Promise<SubjectContext | undefined>;
}

@ApiTags('entitlement')
@ApiBearerAuth()
@Controller({ path: 'me', version: '1' })
export class MeCanController {
  private readonly logger = new Logger(MeCanController.name);

  /**
   * @param subjects `@Optional()`: a root without `BusinessModule` serves no
   * dashboard, and there `businessId` is ignored rather than failing the boot.
   * @param organizers The same for `GroupModule`, `groupId` and `networkId`.
   */
  constructor(
    private readonly resolver: EntitlementResolver,
    private readonly rbac: RbacService,
    @Optional() @Inject(BUSINESS_SUBJECTS) private readonly subjects?: BusinessSubjectsPort,
    @Optional()
    @Inject(ORGANIZER_SUBJECTS)
    private readonly organizers?: OrganizerSubjectsPort,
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
  @ApiBadRequestResponse({ description: 'More than one of businessId, groupId and networkId.' })
  async can(@Req() request: GatedRequest, @Query() query: CanQueryDto): Promise<CanResponseDto> {
    const caller = buildEntitlementContext(request);
    const { businessId, groupId, networkId } = query;
    const named = [businessId, groupId, networkId].filter((id) => id !== undefined).length;
    if (named > 1) {
      throw new BadRequestException('Name at most one of businessId, groupId and networkId.');
    }

    if (businessId !== undefined) {
      return {
        decisions: await this.forSubject(caller, query.keys, {
          scopeId: businessId,
          permissions: BUSINESS_KEY_PERMISSIONS,
          load: async () => {
            const subject = await this.businessOf(businessId);
            return subject === undefined
              ? undefined
              : {
                  categoryIds: subject.categoryIds,
                  planHolder: { userId: subject.ownerUserId, audience: 'business', businessId },
                };
          },
        }),
      };
    }
    if (groupId !== undefined) {
      return {
        decisions: await this.forSubject(caller, query.keys, {
          scopeId: groupId,
          permissions: GROUP_KEY_PERMISSIONS,
          load: () => this.organizerOf(groupId, (port) => port.primaryOrganizerOf(groupId)),
        }),
      };
    }
    if (networkId !== undefined) {
      return {
        decisions: await this.forSubject(caller, query.keys, {
          scopeId: networkId,
          permissions: NETWORK_KEY_PERMISSIONS,
          load: () => this.organizerOf(networkId, (port) => port.founderOf(networkId)),
        }),
      };
    }
    return { decisions: await this.resolver.canAll(caller, query.keys) };
  }

  /**
   * `canAll`, with the subject's plans for each key the caller may act on
   * there. Sequential for the reason `canAll` is, and never consuming.
   */
  private async forSubject(
    caller: EntitlementContext,
    keys: readonly FeatureKey[],
    subject: SubjectQuery,
  ): Promise<Partial<Record<FeatureKey, Decision>>> {
    const decisions: Partial<Record<FeatureKey, Decision>> = {};
    let facts: SubjectContext | undefined | null = null;

    for (const key of keys) {
      if (!isFeatureKey(key)) continue;
      let context = caller;
      // oxlint-disable-next-line no-await-in-loop -- one permission read per key, cached per user.
      if (await this.actsFor(caller, subject.permissions[key], subject.scopeId)) {
        // oxlint-disable-next-line no-await-in-loop -- read once, on the first key that needs it.
        if (facts === null) facts = await subject.load();
        if (facts !== undefined) context = { ...caller, ...facts };
      }
      // oxlint-disable-next-line no-await-in-loop -- see `canAll`.
      decisions[key] = await this.resolver.can(context, key, { consume: false });
    }
    return decisions;
  }

  /** Does the caller hold, at this subject, a permission this key's routes require? */
  private async actsFor(
    caller: EntitlementContext,
    permissions: readonly PermissionKey[] | undefined,
    scopeId: string,
  ): Promise<boolean> {
    if (caller.userId === undefined || permissions === undefined) return false;
    for (const permission of permissions) {
      // oxlint-disable-next-line no-await-in-loop -- the first grant is the answer.
      if (await this.rbac.can(caller.userId, permission, scopeId)) return true;
    }
    return false;
  }

  /**
   * A group's or a network's holder, with the `organizer` audience. Unknown is
   * ownerless (refused at `plan`); a store that cannot answer leaves the
   * caller's own context, as the subject guards do.
   */
  private async organizerOf(
    id: string,
    read: (port: OrganizerSubjectsPort) => Promise<string | null | undefined>,
  ): Promise<SubjectContext | undefined> {
    if (this.organizers === undefined) return undefined;
    try {
      return {
        planHolder: { userId: (await read(this.organizers)) ?? null, audience: 'organizer' },
      };
    } catch (error) {
      this.logger.debug?.(
        `could not resolve the holder of ${id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return undefined;
    }
  }

  /**
   * The listing's owner and categories. A listing that does not exist answers
   * as an ownerless one (refused at `plan`); a store that cannot answer leaves
   * the caller's own context, as the subject guard does.
   */
  private async businessOf(businessId: string): Promise<BusinessSubjectFacts | undefined> {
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
