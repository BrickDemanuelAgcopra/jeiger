/**
 * `/api/v1/admin/audit` — feature map §38's "Immutable audit log of every admin
 * action", and §40's Audit Logs console (`CFG-2`, PRD §8 Auditability).
 *
 * ## One route, and it reads
 *
 * `admin_audit` is append-only, enforced by database triggers on `UPDATE`,
 * `DELETE` and `TRUNCATE` that P07 installed with the table. This controller
 * offers no write of any kind — not because the trigger would refuse one, but
 * because a console with an edit button on the audit log is the single thing an
 * audit log must not have, and the absent route is what stops somebody
 * discovering the trigger at three in the morning.
 *
 * ## Why this did not exist until P31
 *
 * `permission.audit.read` has been in the catalogue since P13 and granted to
 * the Super Admin, Security and the Read-only Auditor — and **no route asked
 * for it**. `test/admin-routes.e2e.test.ts` sweeps the shipped router and fails
 * a route that names no permission; it does not check the reverse, which is how
 * a permission that gated nothing survived three prompts. P31 needs the log
 * back for its "edit config with audit diff visible" criterion, so this is the
 * route that criterion was waiting for.
 *
 * ## `@RequiresPermission` and not `@Roles`
 *
 * The three roles that hold `permission.audit.read` are not a list anybody
 * should restate: the Read-only Auditor is *derived* in `rbac.ts` as every
 * internal permission whose `mutating` flag is false, so naming roles here
 * would go stale the moment a role gains the permission.
 */

import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuditPage } from '@jeiger/contracts';

import { AuditService } from './audit.service.js';
import { AuditPageResponse, AuditQueryDto } from './dto/audit.dto.js';
import { AdminOnly, RequiresPermission } from './rbac/roles.guard.js';

@ApiTags('admin/audit')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/audit', version: '1' })
export class AdminAuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequiresPermission('permission.audit.read')
  @ApiOperation({
    summary: 'A page of the admin audit log, newest first (CFG-2, feature map §38).',
    description:
      'Keyset-paged on `(at, id)`: an offset into a table that only grows at the head skips rows ' +
      'as new ones arrive, and an audit log that omits a row while somebody pages through it is ' +
      'the one kind of log that must not. Filters map to the two indexes the table carries — ' +
      '`entityType`+`entityId` and `actorId` — so both are index scans. `before` and `after` are ' +
      'the stored JSON of the audited entity and their shape varies by `entityType`; the console ' +
      'diffs them structurally rather than knowing any of them.',
  })
  @ApiOkResponse({ type: AuditPageResponse })
  async page(@Query() query: AuditQueryDto): Promise<AuditPage> {
    return this.audit.page({
      entityType: query.entityType,
      entityId: query.entityId,
      actorId: query.actorId,
      action: query.action,
      cursor: query.cursor,
      limit: query.limit,
    });
  }
}
