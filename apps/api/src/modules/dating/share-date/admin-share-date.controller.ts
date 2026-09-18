/**
 * §40's Dating ▸ Share Date — the Share Date manager (P69 · `DATE-6`; feature
 * map §15 "feature manager, link security, geo flag").
 *
 * Three routes, and the split is the P55 one:
 *
 * - **`GET share-date-rules`** (`permission.dating.read`) explains the rules
 *   as resolved — the two keys, the two flags and `date_event.require_match` —
 *   and names where each is edited. Nothing is edited here (the P54 rule).
 *   "Geo flag" is the `share_date` flag's targeting, at `/admin/flags`.
 * - **`GET share-dates`** (`permission.dating.read`) lists links newest first:
 *   ids, counts and dates only. **No names, no contacts and no link** — the
 *   manager needs to see that a link exists and whether it is being opened,
 *   not where somebody is going tonight or who they told.
 * - **`POST share-dates/:shareId/revoke`** (`permission.dating.manage`,
 *   Trust & Safety) is "link security": turn one link off, with a reason,
 *   audited inside the transaction that revokes it.
 *
 * `@AdminOnly()` as well, which `test/admin-routes.e2e.test.ts` sweeps for.
 * The console is TASK-074's.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import type { AdminDateSharePage, AdminShareDateRules } from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AdminDateShareListQueryDto,
  AdminDateSharePageResponse,
  AdminDateShareParamDto,
  AdminDateShareRevokeDto,
  AdminShareDateRulesResponse,
} from '../dto/share-date.dto.js';
import { DateShareStore } from './date-share.store.js';

const READ = 'permission.dating.read';
const MANAGE = 'permission.dating.manage';

/** The audit row's verb and entity. */
export const SHARE_DATE_AUDIT = {
  revoke: 'dating.share_date.revoke',
  entity: 'date_share',
} as const;

const DEFAULT_LIMIT = 25;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/dating', version: '1' })
export class AdminShareDateController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: DateShareStore,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  @Get('share-date-rules')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Share Date and Suggest a Date as resolved: keys, flags, counts (DATE-6).',
    description:
      'The two `share_date.*` keys and `date_event.require_match` (edited at `/admin/config`), the ' +
      '`share_date` and `suggest_a_date` flags whose targeting is the geo experiment (edited at ' +
      '`/admin/flags`), and how many links are live or revoked. Nothing is edited here.',
  })
  @ApiOkResponse({ type: AdminShareDateRulesResponse })
  async rules(): Promise<AdminShareDateRules> {
    const [expiryHoursAfterEnd, maxContacts, requireMatch, counts] = await Promise.all([
      this.config.get('share_date.expiry_hours_after_end', {}),
      this.config.get('share_date.max_contacts', {}),
      this.config.get('date_event.require_match', {}),
      this.store.counts(),
    ]);
    return {
      flag: { key: 'share_date', editor: '/admin/flags' },
      suggestFlag: { key: 'suggest_a_date', editor: '/admin/flags' },
      expiryHoursAfterEnd,
      maxContacts,
      requireMatch,
      counts,
      editor: '/admin/config',
    };
  }

  @Get('share-dates')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Share Date links, newest first — ids, counts and dates only.',
    description:
      'No names, no contacts and no link. Keyset-paged: pass `nextCursor` back as `cursor`.',
  })
  @ApiOkResponse({ type: AdminDateSharePageResponse })
  async list(@Query() query: AdminDateShareListQueryDto): Promise<AdminDateSharePage> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const rows = await this.store.page(decodeCursor(query.cursor), limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map(({ row, contactCount }) => ({
        id: row.id,
        eventId: row.eventId,
        createdBy: row.createdBy,
        createdAt: row.createdAt.toISOString(),
        revokedAt: row.revokedAt?.toISOString() ?? null,
        revokedByAdmin: row.revokedByAdmin,
        contactCount,
        viewCount: row.viewCount,
        lastViewedAt: row.lastViewedAt?.toISOString() ?? null,
      })),
      nextCursor:
        rows.length > limit && last !== undefined
          ? encodeCursor(last.row.createdAt, last.row.id)
          : null,
    };
  }

  @Post('share-dates/:shareId/revoke')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Turn one Share Date link off — link security (DATE-6).',
    description:
      'Anyone opening the link is told it has been turned off. The reason is written to ' +
      '`admin_audit` in the same transaction. Revoking an already revoked link changes nothing.',
  })
  @ApiNoContentResponse({ description: 'Off.' })
  @ApiNotFoundResponse({ description: 'No such link.' })
  async revoke(
    @CurrentUser() principal: Principal,
    @Param() params: AdminDateShareParamDto,
    @Body() body: AdminDateShareRevokeDto,
  ): Promise<void> {
    const found = await this.store.findById(params.shareId);
    if (found === undefined) throw new NotFoundException('No such link.');

    await this.dataSource.transaction(async (manager) => {
      const revoked = await this.store.revokeByAdmin(
        params.shareId,
        principal.id,
        body.reason,
        manager,
      );
      if (!revoked) return;
      await this.audit.record(
        {
          actorId: principal.id,
          action: SHARE_DATE_AUDIT.revoke,
          entityType: SHARE_DATE_AUDIT.entity,
          entityId: params.shareId,
          before: { revokedAt: null },
          // Never a name or a contact: `admin_audit` is append-only and outlives an erasure.
          after: { eventId: found.eventId, reason: body.reason },
        },
        manager,
      );
    });
  }
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, 'utf8').toString('base64url');
}

/** A cursor that does not decode starts from the top rather than failing the page. */
function decodeCursor(cursor: string | undefined): { createdAt: Date; id: string } | null {
  if (cursor === undefined) return null;
  const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const createdAt = new Date(at ?? '');
  if (Number.isNaN(createdAt.getTime()) || id === undefined || !/^[0-9a-f-]{36}$/u.test(id)) {
    return null;
  }
  return { createdAt, id };
}
