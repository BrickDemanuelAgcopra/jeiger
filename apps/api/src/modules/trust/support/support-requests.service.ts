/**
 * Support requests and the priority tier (TASK-092g · `PLAN-2`; feature map
 * §39 "Premium value drivers … support-tier routing (priority queue SLA)",
 * §38's support console; ADR-126).
 *
 * `support.priority` was a catalogued perk nothing read. Here it routes:
 *
 * - **Filing** asks the `support_requests` flag (P82b: it gates no feature key
 *   — every account may ask for help) and then `can(support.priority)` with
 *   nothing consumed. The answer is the request's **tier, frozen** on the row:
 *   a request does not change queues because a plan lapsed while it waited,
 *   and an upgrade after filing does not jump a queue somebody else was
 *   already in. `due_at` is the tier's `support.response_sla_hours` for the
 *   filer's region, from the filing instant — `NULL` while no hours exist.
 * - **The queue** is every request not closed, in `compareSupportQueue` order
 *   (priority first, then the earliest deadline, then the oldest), sorted by
 *   that one contracts function so the database and a test cannot disagree.
 * - **An agent** moves a request along `SUPPORT_REQUEST_TRANSITIONS` under its
 *   row lock, audited in the same transaction.
 *
 * Its rows are the filer's words, so `AUTH-6` erases and exports them.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  compareSupportQueue,
  supportDueAt,
  supportTransitionAllowed,
  type AdminSupportQueue,
  type AdminSupportRequest,
  type CreateSupportRequest,
  type FlagContext,
  type SupportRequest,
  type SupportRequestStatus,
  type SupportTier,
} from '@jeiger/contracts';
import type { DataSource, EntityManager } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { FlagsService } from '../../flags/flags.service.js';

export const SUPPORT_REQUEST_AUDIT = {
  entityType: 'support_request',
  status: 'support_request.status',
} as const;

/** The newest rows the queue reads. An agent works from the front. */
const QUEUE_LIMIT = 200;

export class SupportRequestRejectedError extends Error {
  constructor(
    readonly reason: 'flag' | 'too_many_open' | 'not_found' | 'transition',
    message: string,
  ) {
    super(message);
    this.name = 'SupportRequestRejectedError';
  }
}

interface RequestRow {
  id: string;
  user_id: string;
  subject: string;
  body: string;
  tier: SupportTier;
  status: SupportRequestStatus;
  due_at: Date | null;
  created_at: Date;
  updated_at: Date;
  closed_at: Date | null;
}

const COLUMNS =
  'id, user_id, subject, body, tier, status, due_at, created_at, updated_at, closed_at';

@Injectable()
export class SupportRequestService implements OnModuleInit {
  private readonly logger = new Logger(SupportRequestService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly flags: FlagsService,
    private readonly entitlements: EntitlementResolver,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    private readonly dataRights: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.dataRights.register({
      name: 'support_requests',
      erase: async (userId) => ({
        removed: {
          support_requests: await this.count(
            `WITH gone AS (DELETE FROM support_requests WHERE user_id = $1 RETURNING 1)
             SELECT count(*)::int AS n FROM gone`,
            userId,
          ),
        },
        retained: {},
      }),
      exportFor: async (userId) => ({
        supportRequests: (await this.listFor(userId)).map((request) => ({
          subject: request.subject,
          body: request.body,
          tier: request.tier,
          status: request.status,
          createdAt: request.createdAt,
          closedAt: request.closedAt,
        })),
      }),
    });
  }

  /** `POST /me/support-requests`. */
  async file(args: {
    readonly userId: string;
    readonly input: CreateSupportRequest;
    readonly entitlement: EntitlementContext;
    readonly flags: FlagContext;
    readonly now?: Date;
  }): Promise<SupportRequest> {
    const now = args.now ?? new Date();
    if (!(await this.flags.isOn('support_requests', args.flags))) {
      throw new SupportRequestRejectedError('flag', 'Support requests are not available here.');
    }

    const tier = await this.tierOf(args.entitlement);
    const scope =
      args.entitlement.country === undefined ? {} : { region: args.entitlement.country };
    const dueAt = supportDueAt(
      now,
      tier,
      await this.config.get('support.response_sla_hours', scope),
    );

    const openMax = await this.config.get('support.open_requests_max');
    const row = await this.dataSource.transaction(async (manager) => {
      // One account's filings serialise, so the open-request cap holds under a race.
      await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `support_requests:${args.userId}`,
      ]);
      const open = await manager.query<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM support_requests WHERE user_id = $1 AND status <> 'closed'`,
        [args.userId],
      );
      if ((open[0]?.n ?? 0) >= openMax) return null;
      const inserted = await manager.query<RequestRow[]>(
        `INSERT INTO support_requests (user_id, subject, body, tier, due_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $6)
         RETURNING ${COLUMNS}`,
        [args.userId, args.input.subject, args.input.body, tier, dueAt, now],
      );
      return inserted[0] ?? null;
    });
    if (row === null) {
      throw new SupportRequestRejectedError(
        'too_many_open',
        `You already have ${openMax} open requests. We will answer those first.`,
      );
    }
    return toRequest(row);
  }

  /** `GET /me/support-requests` — the filer's own, newest first. */
  async listFor(userId: string): Promise<SupportRequest[]> {
    const rows = await this.dataSource.query<RequestRow[]>(
      `SELECT ${COLUMNS} FROM support_requests WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [userId],
    );
    return rows.map(toRequest);
  }

  /** `GET /admin/support/requests` — the queue, front first. */
  async queue(args: {
    readonly status?: SupportRequestStatus | undefined;
    readonly now?: Date;
  }): Promise<AdminSupportQueue> {
    const now = args.now ?? new Date();
    const rows = await this.dataSource.query<RequestRow[]>(
      args.status === undefined
        ? `SELECT ${COLUMNS} FROM support_requests WHERE status <> 'closed'
             ORDER BY created_at LIMIT ${QUEUE_LIMIT}`
        : `SELECT ${COLUMNS} FROM support_requests WHERE status = $1
             ORDER BY created_at LIMIT ${QUEUE_LIMIT}`,
      args.status === undefined ? [] : [args.status],
    );
    const items = rows
      .map((row) => ({
        row,
        entry: { id: row.id, tier: row.tier, dueAt: row.due_at, createdAt: row.created_at },
      }))
      .toSorted((a, b) => compareSupportQueue(a.entry, b.entry))
      .map(({ row }) => toAdminRequest(row, now));
    return { now: now.toISOString(), items, total: items.length };
  }

  /** `POST /admin/support/requests/:id/status`. */
  async move(args: {
    readonly id: string;
    readonly status: SupportRequestStatus;
    readonly note: string | null;
    readonly actorId: string;
    readonly now?: Date;
  }): Promise<AdminSupportRequest> {
    const now = args.now ?? new Date();
    const outcome = await this.dataSource.transaction(async (manager) => {
      const current = await this.lock(manager, args.id);
      if (current === null) return 'not_found' as const;
      if (!supportTransitionAllowed(current.status, args.status)) return 'transition' as const;
      const closing = args.status === 'closed';
      const updated = await manager.query<RequestRow[]>(
        `WITH changed AS (
           UPDATE support_requests
              SET status = $2, updated_at = $3::timestamptz,
                  closed_at = CASE WHEN $4::boolean THEN $3::timestamptz ELSE NULL END,
                  closed_by = CASE WHEN $4::boolean THEN $5::uuid ELSE NULL END
            WHERE id = $1
        RETURNING ${COLUMNS})
         SELECT * FROM changed`,
        [args.id, args.status, now, closing, args.actorId],
      );
      await this.audit.record(
        {
          actorId: args.actorId,
          action: SUPPORT_REQUEST_AUDIT.status,
          entityType: SUPPORT_REQUEST_AUDIT.entityType,
          entityId: args.id,
          before: { status: current.status },
          after: { status: args.status, ...(args.note == null ? {} : { note: args.note }) },
        },
        manager,
      );
      return updated[0] ?? null;
    });
    if (outcome === 'not_found' || outcome === null) {
      throw new SupportRequestRejectedError('not_found', 'There is no such support request.');
    }
    if (outcome === 'transition') {
      throw new SupportRequestRejectedError(
        'transition',
        'That request cannot move to that status from where it is.',
      );
    }
    return toAdminRequest(outcome, now);
  }

  /**
   * The tier a filing is routed to. A `can()` that cannot answer is the
   * standard queue — never a refused request: asking for help must not depend
   * on the entitlement cache being up.
   */
  private async tierOf(entitlement: EntitlementContext): Promise<SupportTier> {
    try {
      const decision = await this.entitlements.can(entitlement, 'support.priority', {
        consume: false,
      });
      return decision.allowed ? 'priority' : 'standard';
    } catch (error) {
      this.logger.warn(
        `support.priority could not be resolved; filed in the standard queue: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return 'standard';
    }
  }

  private async lock(manager: EntityManager, id: string): Promise<RequestRow | null> {
    const rows = await manager.query<RequestRow[]>(
      `SELECT ${COLUMNS} FROM support_requests WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return rows[0] ?? null;
  }

  private async count(sql: string, userId: string): Promise<number> {
    const rows = await this.dataSource.query<{ n: number }[]>(sql, [userId]);
    return rows[0]?.n ?? 0;
  }
}

function toRequest(row: RequestRow): SupportRequest {
  return {
    id: row.id,
    subject: row.subject,
    body: row.body,
    tier: row.tier,
    status: row.status,
    dueAt: row.due_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    closedAt: row.closed_at?.toISOString() ?? null,
  };
}

function toAdminRequest(row: RequestRow, now: Date): AdminSupportRequest {
  return {
    ...toRequest(row),
    userId: row.user_id,
    overdue: row.status !== 'closed' && row.due_at !== null && row.due_at.getTime() < now.getTime(),
  };
}
