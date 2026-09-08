/**
 * `/api/v1/admin/data-requests` — the subject-access-request manager
 * (feature map §1 "Subject-access-request manager", §38 support console).
 *
 * One queue holding all three kinds — export, immediate erasure, and
 * support-assisted recovery — because feature map §38 gives the support console
 * one list and because the operator's question is the same for all of them:
 * what is outstanding, and what did we do about it.
 *
 * **`@AdminOnly()` and audited, both non-negotiable.** CLAUDE.md: "every admin
 * route carries `@AdminOnly()`" and "every admin mutation calls
 * `AuditService.record({...}, manager)` **inside its own transaction**". The one
 * mutation here does exactly that, and its `note` is mandatory — a request
 * closed as "rejected" with no reason beside it is a decision nobody can review
 * six months later.
 *
 * **The console never renders an address.** A recovery request stores the
 * claimed identifier as a ciphertext plus a blind index, and this controller
 * exposes only the index-based *search*: an operator who already knows the
 * address can find the request, and an operator browsing the queue cannot read
 * addresses out of it in bulk. That is the same asymmetry `users.email_index`
 * exists to provide.
 */

import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, type FindOptionsWhere } from 'typeorm';
import { DEFAULT_PAGE_SIZE, decodeCursor, encodeCursor } from '@jeiger/contracts';
import { z } from 'zod';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { AuditService } from '../../config/audit.service.js';
import { rethrowAsHttp } from '../auth-error.mapper.js';
import { BlindIndex } from '../crypto/blind-index.js';
import { CurrentUser } from '../current-user.decorator.js';
import {
  AdminDataRequestPageDto,
  AdminDataRequestQueryDto,
  DataRequestDecisionDto,
} from '../dto/account.dto.js';
import { DataRequest } from '../entities/data-request.entity.js';
import { DataRequestRejectedError, type Principal } from '../identity.types.js';
import { toAdminDataRequest } from './data-request.mapper.js';
import { RequestIdParamDto } from './me-account.controller.js';

/** The `admin_audit` verb and entity type for this console. */
export const DATA_REQUEST_AUDIT_ACTION = 'data_request.decide';
export const DATA_REQUEST_AUDIT_ENTITY_TYPE = 'data_request';

/** The cursor: the instant of the last row, and its id to break ties. */
const CursorSchema = z.object({ at: z.string(), id: z.string() }).strict();

@ApiTags('admin/data-requests')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/data-requests', version: '1' })
export class AdminDataRequestsController {
  constructor(
    @InjectRepository(DataRequest) private readonly requests: Repository<DataRequest>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly blindIndex: BlindIndex,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequiresPermission('permission.user.read')
  @ApiOperation({
    summary: 'The outstanding data-subject requests (feature map §1, §38).',
    description:
      'Filterable by kind and status. `identifier` searches by the address or number a ' +
      'recovery request named — through the blind index, so the queue itself never renders one.',
  })
  @ApiOkResponse({ type: AdminDataRequestPageDto })
  async list(@Query() query: AdminDataRequestQueryDto): Promise<AdminDataRequestPageDto> {
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const cursor = decodeCursor(CursorSchema, query.cursor);

    const where: FindOptionsWhere<DataRequest> = {};
    if (query.kind !== undefined) where.kind = query.kind;
    if (query.status !== undefined) where.status = query.status;
    if (query.identifier !== undefined) where.subjectIndex = this.indexFor(query.identifier);

    const builder = this.requests
      .createQueryBuilder('r')
      .where(where)
      .orderBy('r.requested_at', 'DESC')
      .addOrderBy('r.id', 'DESC')
      // One more than asked for: the extra row is how "is there another page"
      // is answered without a second `COUNT` over a growing table.
      .take(limit + 1);

    if (cursor !== null) {
      builder.andWhere('(r.requested_at, r.id) < (:at, :id)', { at: cursor.at, id: cursor.id });
    }

    const rows = await builder.getMany();
    const page = rows.slice(0, limit);
    const last = page.at(-1);

    return {
      items: page.map((row) => toAdminDataRequest(row)),
      nextCursor:
        rows.length > limit && last !== undefined
          ? encodeCursor({ at: last.requestedAt.toISOString(), id: last.id })
          : null,
      hasMore: rows.length > limit,
    };
  }

  @Patch(':id')
  @RequiresPermission('permission.user.data_request')
  @ApiOperation({
    summary: 'Close a data-subject request (feature map §38).',
    description:
      'The note is mandatory and audited. Closing a request does not perform it — an erasure ' +
      'runs on the queue and an export is built by a job; this records that a human has ' +
      'finished with the row.',
  })
  @ApiOkResponse({ description: 'Closed.' })
  @ApiNotFoundResponse({ description: 'No such request.' })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: RequestIdParamDto,
    @Body() body: DataRequestDecisionDto,
  ): Promise<{ updated: true }> {
    try {
      await this.dataSource.transaction(async (manager) => {
        const repository = manager.getRepository(DataRequest);
        const before = await repository.findOne({ where: { id: params.id } });
        if (before === null) {
          throw new DataRequestRejectedError('not_found', 'No such request.');
        }

        const after = {
          status: body.status,
          note: body.note,
          handledBy: principal.id,
          completedAt: new Date(),
        };
        await repository.update({ id: params.id }, after);

        // In the same transaction as the change, so the two cannot disagree —
        // and the case where they disagree is exactly the case anyone audits.
        await this.audit.record(
          {
            actorId: principal.id,
            action: DATA_REQUEST_AUDIT_ACTION,
            entityType: DATA_REQUEST_AUDIT_ENTITY_TYPE,
            entityId: params.id,
            // The subject's id and the outcome, never the claimed identifier:
            // an audit row is read far more often than a request row.
            before: { status: before.status, handledBy: before.handledBy },
            after: { status: after.status, handledBy: after.handledBy, note: after.note },
          },
          manager,
        );
      });

      return { updated: true };
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  /**
   * The blind index for whatever the operator typed.
   *
   * A leading `+` means a phone number, anything else an address — the same
   * split `AccountRecoveryDto` makes on the way in, and it has to agree with it
   * exactly or the search finds nothing.
   */
  private indexFor(identifier: string): string {
    return identifier.trim().startsWith('+')
      ? this.blindIndex.forPhone(identifier)
      : this.blindIndex.forEmail(identifier);
  }
}
