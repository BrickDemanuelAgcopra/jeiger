/**
 * `/api/v1/admin/support` — the customer support console (feature map §38).
 *
 * > "Customer support console: user search (ID/phone/email), profile viewer,
 * > account/verification/subscription/entitlement status, match & conversation
 * > viewer (restricted), device/login/location history, moderation history,
 * > appeals, refunds, data requests"
 *
 * **User search is not here.** It is `GET /admin/users?identifier=…`, which P13
 * shipped behind `permission.user.read` and which resolves an address through
 * the blind index. A second search endpoint would be a second way to look
 * somebody up, with a second set of rules about what it discloses.
 *
 * Everything else is a **dossier**: one route that fans out over
 * `SupportConsoleRegistry` and returns a panel per section, each with its own
 * permission and its own availability. A panel a caller may not see says
 * `forbidden`; a panel nothing has claimed says `unclaimed`; a panel that broke
 * says `failed`. A support agent must not confuse "this person has no
 * subscription" with "the subscription module did not answer".
 *
 * ## The conversation viewer is a separate route, and it is audited per read
 *
 * §38 calls it "(restricted)" and this is what that means here:
 *
 *  - it needs `permission.user.impersonate` — reading somebody's
 *    correspondence is the same class of act as looking through their eyes, and
 *    §38 gives that permission to Customer Support and to nobody else outside
 *    the Super Admin;
 *  - it needs a **reason**, with the same floor every other admin reason has;
 *  - the `admin_audit` row is written **before** the messages are returned, so
 *    a read that then failed is still a read that happened. That ordering is
 *    the same one `ErasureService` uses for its receipt, and for the same
 *    reason: the record must not be able to be lost by the thing it records
 *    going wrong.
 */

import { Controller, Get, Inject, NotFoundException, Param, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { SUPPORT_SECTIONS, type PermissionKey, type SupportSection } from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  SupportConversationParamDto,
  SupportConversationQueryDto,
  SupportDossierResponse,
  SupportUserParamDto,
} from '../dto/admin-trust.dto.js';
import {
  SUPPORT_CONVERSATIONS,
  type SupportConversationView,
  type SupportConversationsPort,
} from './support-conversations.port.js';
import { SupportConsoleRegistry } from './support-console.registry.js';

/**
 * The sections the dossier loads.
 *
 * Everything except `conversations`, which is its own route for the reason the
 * header gives — it is per thread and audited per read, so it cannot be a panel
 * that loads with a page.
 */
const DOSSIER_SECTIONS: readonly SupportSection[] = SUPPORT_SECTIONS.filter(
  (section) => section !== 'conversations',
);

/** How many threads the list shows. A console page, not an export. */
const THREAD_LIST_LIMIT = 50;

@ApiTags('admin/support')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/support', version: '1' })
export class AdminSupportController {
  constructor(
    private readonly registry: SupportConsoleRegistry,
    private readonly rbac: RbacService,
    private readonly audit: AuditService,
    @Inject(SUPPORT_CONVERSATIONS)
    private readonly conversations: SupportConversationsPort,
  ) {}

  /**
   * `GET /admin/support/users/:userId` — everything the platform can say about
   * an account, in one page.
   *
   * Gated at `permission.user.read`, which is the *floor*: a caller who holds
   * only that sees the panels whose contributors ask for only that, and the
   * rest come back `forbidden`. Gating the route at the widest permission any
   * panel needs would be the arrangement in which everybody who can look up an
   * email address can also read DMs.
   */
  @Get('users/:userId')
  @RequiresPermission('permission.user.read')
  @ApiOperation({
    summary: 'One account’s support dossier — feature map §38’s console, as panels.',
    description:
      'Each panel is contributed by the module that owns the rows. `available: false` carries a reason: `unclaimed` (no module answers this yet), `forbidden` (you may not see it) or `failed` (it broke). Three different things.',
  })
  @ApiOkResponse({ type: SupportDossierResponse })
  async dossier(
    @CurrentUser() principal: Principal,
    @Param() params: SupportUserParamDto,
  ): Promise<SupportDossierResponse> {
    const panels = await this.registry.load(params.userId, DOSSIER_SECTIONS, async (permission) =>
      this.rbac.can(principal.id, permission as PermissionKey),
    );

    return { userId: params.userId, panels };
  }

  /**
   * `GET /admin/support/users/:userId/conversations` — the threads, without a
   * word of what was said.
   *
   * Metadata only, so an agent can find the thread a customer is describing
   * before deciding to open it. Not audited: knowing that two accounts have a
   * thread is what the dossier already establishes, and an audit row per page
   * render would bury the reads that matter.
   */
  @Get('users/:userId/conversations')
  @RequiresPermission('permission.user.impersonate')
  @ApiOperation({
    summary: 'The threads this account is in. Metadata only — no message bodies.',
  })
  @ApiOkResponse({ type: Object, isArray: true })
  async threads(@Param() params: SupportUserParamDto): Promise<readonly SupportConversationView[]> {
    return this.conversations.listFor(params.userId, THREAD_LIST_LIMIT);
  }

  /**
   * `GET /admin/support/conversations/:conversationId` — read one thread.
   *
   * The restricted viewer. See the header: a reason is mandatory and the audit
   * row is written before a single message is returned.
   */
  @Get('conversations/:conversationId')
  @RequiresPermission('permission.user.impersonate')
  @ApiOperation({
    summary: 'Read one conversation (restricted).',
    description:
      'Needs `permission.user.impersonate` and a stated reason, and writes admin_audit BEFORE the messages are returned — so a read that then failed is still a read that happened.',
  })
  @ApiOkResponse({ type: Object })
  @ApiNotFoundResponse({ description: 'No such conversation.' })
  async thread(
    @CurrentUser() principal: Principal,
    @Param() params: SupportConversationParamDto,
    @Query() query: SupportConversationQueryDto,
  ): Promise<SupportConversationView> {
    /*
     * Before the read, and outside any transaction — there is nothing to roll
     * back and nothing this row should be able to disappear with.
     */
    await this.audit.record({
      actorId: principal.id,
      action: 'trust.support.conversation_read',
      entityType: 'conversation',
      entityId: params.conversationId,
      after: { reason: query.reason, limit: query.limit ?? THREAD_LIST_LIMIT },
    });

    const thread = await this.conversations.thread(
      params.conversationId,
      query.limit ?? THREAD_LIST_LIMIT,
    );
    if (thread === null) throw new NotFoundException('No such conversation.');
    return thread;
  }
}
