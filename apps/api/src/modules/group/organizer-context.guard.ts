/**
 * `request.planHolder` for a request about a group or a network (ADR-177,
 * TASK-217).
 *
 * The organizer twins of `BusinessCategoryContextGuard` and
 * `OrganizationContextGuard`. Each reads its route parameter, looks the subject
 * up once, and writes the account whose plans steps 4 and 6 read for an
 * organizer-audience key (`branding`, `sponsors`, `analytics.pro`,
 * `group.dues`), with the `organizer` audience:
 *
 * - a group's is its **Primary Organizer**, the account `GroupUpgradesService`
 *   already renders the group's branding and sponsors from;
 * - a network's is its **founder** (PRD §12 q917), the account its sponsor
 *   strip and `api.access` already ask.
 *
 * ## Why guards, and why at the controller
 *
 * For the reason the business guard gives: Nest runs controller guards before
 * route guards, and `@Requires()` attaches `RequiresGuard` at the route, so a
 * class-level attachment is the one guaranteed to run first.
 *
 * ## They never refuse
 *
 * An unknown subject, or one with no organizer, is `{ userId: null }`, so an
 * organizer-audience key is refused at `plan` and the handler still answers
 * its own 404. A store that cannot answer leaves the field absent, which keeps
 * the caller's plans, the answer before `organizer_plan_holder`. Who may act
 * for the subject is the route's scoped `@RequiresPermission`, which
 * `RequiresGuard` runs first whenever the holder applies.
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

import type { PlanHolder } from '../entitlement/can/entitlement-context.js';
import {
  ORGANIZER_SUBJECTS,
  type OrganizerSubjectsPort,
} from '../entitlement/can/organizer-subject.js';

/** The route parameters these guards read. */
export const GROUP_ID_PARAM = 'groupId';
export const NETWORK_ID_PARAM = 'networkId';

/** The slice of the request they write. */
interface OrganizerContextRequest {
  params?: Record<string, string | undefined>;
  planHolder?: PlanHolder;
}

/** One lookup, written once; shared by both guards so they cannot drift apart. */
async function attachHolder(
  context: ExecutionContext,
  param: string,
  lookup: (id: string) => Promise<string | null | undefined>,
  logger: Logger,
): Promise<boolean> {
  const request = context.switchToHttp().getRequest<OrganizerContextRequest>();
  const id = request.params?.[param];

  // Absent on a route without the parameter; already written when attached twice.
  if (id === undefined || request.planHolder !== undefined) return true;

  try {
    request.planHolder = { userId: (await lookup(id)) ?? null, audience: 'organizer' };
  } catch (error) {
    // Left absent. See the header.
    logger.debug?.(
      `could not resolve the holder of ${param} ${id}: ` +
        (error instanceof Error ? error.message : 'unknown error'),
    );
  }
  return true;
}

@Injectable()
export class GroupContextGuard implements CanActivate {
  private readonly logger = new Logger(GroupContextGuard.name);

  constructor(@Inject(ORGANIZER_SUBJECTS) private readonly subjects: OrganizerSubjectsPort) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    return attachHolder(
      context,
      GROUP_ID_PARAM,
      (id) => this.subjects.primaryOrganizerOf(id),
      this.logger,
    );
  }
}

@Injectable()
export class NetworkContextGuard implements CanActivate {
  private readonly logger = new Logger(NetworkContextGuard.name);

  constructor(@Inject(ORGANIZER_SUBJECTS) private readonly subjects: OrganizerSubjectsPort) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    return attachHolder(
      context,
      NETWORK_ID_PARAM,
      (id) => this.subjects.founderOf(id),
      this.logger,
    );
  }
}

/**
 * Put the group's Primary Organizer on the request before anything gated reads
 * it. Applied **at the class**; `plan-holder-sweep.e2e.test.ts` holds every
 * `:groupId` controller with an organizer-audience `@Requires()` to it.
 */
export const WithGroupContext = (): ClassDecorator => applyDecorators(UseGuards(GroupContextGuard));

/** The same for a network and its founder. */
export const WithNetworkContext = (): ClassDecorator =>
  applyDecorators(UseGuards(NetworkContextGuard));
