/* oxlint-disable no-await-in-loop -- a statement's lines are applied in
   order, one at a time, inside one transaction: each locks its claim. */
/**
 * Reconciling provider-reported ordering claims against the provider's
 * statement — TASK-106i (`MON-3`, `RST-3`; feature map §39 commissions row
 * "reconciliation"; PRD §12 q882; ADR-167).
 *
 * ## What a statement does
 *
 * A provider that reports orders is an **integration partner**
 * (`partners.ordering_provider`, read through `ORDERING_PARTNERS`). Its
 * statement lists orders and, for each, whether it accepts owing the
 * commission on it and at what figure. Finance records it here from what the
 * provider sent (no provider's statement API is documented — q883 — so no
 * adapter fetches one, q1158). Each line is decided by
 * `orderingStatementOutcomeOf`:
 *
 * - `settled` moves the claim's `order` transaction `pending → succeeded`;
 * - `rejected` moves it `pending → failed`;
 * - every other outcome moves nothing and is recorded as what it was.
 *
 * ## Settled once
 *
 * One statement per provider reference (`ON CONFLICT DO NOTHING` →
 * `duplicate_statement`); within it, each claim is locked `FOR UPDATE`, decided,
 * and marked on `restaurant_orders` (a guard trigger refuses a second
 * decision; a partial unique index allows one deciding line per order). The
 * ledger is advanced **inside** the statement's transaction and before its
 * commit: `LedgerService.advance` answers the row unchanged when it is already
 * at the target, so a statement whose commit failed is re-recorded with the
 * same result and nothing moves twice.
 *
 * Reconciliation is not gated by a flag or a plan: it records what a partner
 * said about money already claimed.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  DECIDING_STATEMENT_OUTCOMES,
  OrderingStatementInputSchema,
  orderingStatementCountsOf,
  orderingStatementOutcomeOf,
  type OrderingStatement,
  type OrderingStatementList,
  type OrderingStatementOutcome,
  type OrderingStatementSummary,
} from '@jeiger/contracts';

import { LEDGER, type LedgerPort } from '../../commerce/ledger/ledger.port.js';
import { AuditService } from '../../config/audit.service.js';
import {
  ORDERING_PARTNERS,
  type OrderingPartnersPort,
} from '../../monetization/affiliates/ordering-partners.port.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import { OrderingRegistry } from './ordering.port.js';
import {
  OrderingStore,
  type OrderingStatementLineRow,
  type OrderingStatementRow,
} from './ordering.store.js';

export const ORDERING_STATEMENT_AUDIT = {
  entityType: 'ordering_statement',
  record: 'ordering_statement.record',
} as const;

@Injectable()
export class OrderingStatementsService {
  private readonly logger = new Logger(OrderingStatementsService.name);

  constructor(
    private readonly store: OrderingStore,
    private readonly registry: OrderingRegistry,
    private readonly audit: AuditService,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    @Optional()
    @Inject(ORDERING_PARTNERS)
    private readonly partners: OrderingPartnersPort | null = null,
  ) {}

  /** Record one provider statement and apply every line of it. */
  async record(body: unknown, actorId: string, now = new Date()): Promise<OrderingStatement> {
    const input = parse(OrderingStatementInputSchema, body);
    if (this.registry.registered(input.provider) === undefined) {
      throw new RestaurantRejectedError('not_found', 'No such ordering provider.');
    }
    const partner = (await this.partners?.partnerFor(input.provider)) ?? null;
    if (partner === null) {
      throw new RestaurantRejectedError(
        'no_ordering_partner',
        'No live integration partner is this ordering provider; register one first.',
        { provider: input.provider },
      );
    }

    const statementId = await this.store.transaction(async (manager) => {
      const statement = await this.store.insertStatement(manager, {
        provider: input.provider,
        partnerId: partner.partnerId,
        reference: input.reference,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        recordedBy: actorId,
      });
      if (statement === null) {
        throw new RestaurantRejectedError(
          'duplicate_statement',
          'That statement has already been recorded.',
          { provider: input.provider, reference: input.reference },
        );
      }
      const outcomes: OrderingStatementOutcome[] = [];
      for (const [position, line] of input.lines.entries()) {
        const order = await this.store.lockOrder(manager, input.provider, line.providerOrderId);
        const outcome = orderingStatementOutcomeOf(order, line);
        if (order !== null && DECIDING_STATEMENT_OUTCOMES.includes(outcome)) {
          const target = outcome === 'settled' ? 'succeeded' : 'failed';
          const moved = await this.ledger.advance(order.transactionId, target);
          if (moved?.status !== target) {
            // The claim's ledger row is somewhere a statement cannot take it
            // from: an incident, not a line to record as decided.
            throw new Error(
              `ordering claim ${order.id}: transaction ${order.transactionId} is ` +
                `${moved?.status ?? 'missing'}, not ${target}`,
            );
          }
          await this.store.reconcileOrder(
            manager,
            order.id,
            outcome === 'settled' ? 'settled' : 'rejected',
            now,
          );
        }
        await this.store.insertStatementLine(manager, {
          statementId: statement.id,
          position,
          providerOrderId: line.providerOrderId,
          orderId: order?.id ?? null,
          verdict: line.verdict,
          outcome,
          commissionMinor: line.commissionMinor,
          currency: line.currency,
          note: line.note ?? null,
        });
        outcomes.push(outcome);
      }
      await this.audit.record(
        {
          actorId,
          action: ORDERING_STATEMENT_AUDIT.record,
          entityType: ORDERING_STATEMENT_AUDIT.entityType,
          entityId: statement.id,
          before: null,
          after: {
            provider: input.provider,
            partnerId: partner.partnerId,
            reference: input.reference,
            periodStart: input.periodStart,
            periodEnd: input.periodEnd,
            counts: orderingStatementCountsOf(outcomes),
          },
        },
        manager,
      );
      return statement.id;
    });
    this.logger.log(`recorded ${input.provider} statement ${input.reference}`);
    return this.get(statementId);
  }

  async list(filter: {
    readonly provider: string | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<OrderingStatementList> {
    const rows = await this.store.statements({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    const lines = await this.store.statementLines(page.map((row) => row.id));
    return {
      items: page.map((row) =>
        summaryOf(
          row,
          lines.filter((line) => line.statementId === row.id),
        ),
      ),
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async get(statementId: string): Promise<OrderingStatement> {
    const row = await this.store.statement(statementId);
    if (row === null) throw new RestaurantRejectedError('not_found', 'No such statement.');
    const lines = await this.store.statementLines([row.id]);
    return {
      ...summaryOf(row, lines),
      lines: lines.map((line) => ({
        providerOrderId: line.providerOrderId,
        orderId: line.orderId,
        verdict: line.verdict,
        outcome: line.outcome,
        commissionMinor: line.commissionMinor,
        currency: line.currency,
        recordedCommissionMinor: line.recordedCommissionMinor,
        note: line.note,
      })),
    };
  }
}

function summaryOf(
  row: OrderingStatementRow,
  lines: readonly OrderingStatementLineRow[],
): OrderingStatementSummary {
  return {
    id: row.id,
    provider: row.provider,
    partnerId: row.partnerId,
    reference: row.reference,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    counts: orderingStatementCountsOf(lines.map((line) => line.outcome)),
    createdAt: row.createdAt.toISOString(),
  };
}
