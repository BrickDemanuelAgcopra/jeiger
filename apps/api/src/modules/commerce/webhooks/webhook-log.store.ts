/**
 * The only code that reads or writes `webhook_events` — and therefore the whole
 * of "a replayed webhook is a no-op".
 *
 * ## The claim, not the check
 *
 * {@link claim} is `INSERT … ON CONFLICT DO NOTHING` on `(provider, event_id)`.
 * It does not read first. A read-then-insert has a window between the two, and
 * Stripe genuinely does deliver the same event twice within that window — its
 * retry schedule starts at seconds, and a pod that was slow to answer gets a
 * second delivery while the first is still running. Two deliveries that each
 * passed a read would each dispatch, and `invoice.paid` dispatched twice is a
 * subscription extended twice.
 *
 * The insert is also why catching a unique violation was not an option: in
 * PostgreSQL a constraint violation **aborts the enclosing transaction**, which
 * P25 learned the hard way (`CaseStore.openOrAttach`, recorded in ADR-032 §1).
 * `DO NOTHING` makes the loser's insert a no-op that waits for the winner.
 *
 * ## A replay is `duplicate`, not silence
 *
 * The loser records nothing new but the controller answers 200 and the
 * *original* row is left as it was. An operator reading the webhook log sees
 * one row per event with the outcome of the one dispatch — and
 * `GET /admin/finance/webhooks` reports `duplicate` counts from the delivery
 * headers, so "Stripe is retrying this" is visible rather than inferred from
 * nothing changing.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, LessThanOrEqual, Repository } from 'typeorm';
import type { WebhookProvider, WebhookStatus } from '@jeiger/contracts';

import { WebhookEventRow } from '../entities/commerce-ops.entity.js';

/** What {@link WebhookLogStore.claim} answers. */
export interface WebhookClaim {
  /** `true` when this call is the one that should dispatch the event. */
  readonly won: boolean;
  /** The row, whether this call created it or found it. */
  readonly id: string;
}

@Injectable()
export class WebhookLogStore {
  constructor(
    @InjectRepository(WebhookEventRow) private readonly rows: Repository<WebhookEventRow>,
  ) {}

  /**
   * Claim one delivery. See the file header.
   *
   * @returns `won: false` when this provider event id has already been
   * recorded — which is exactly "a replayed webhook is a no-op".
   */
  async claim(input: {
    readonly provider: WebhookProvider;
    readonly eventId: string;
    readonly type: string;
    readonly payload: Record<string, unknown>;
  }): Promise<WebhookClaim> {
    const inserted = await this.rows
      .createQueryBuilder()
      .insert()
      .into(WebhookEventRow)
      .values({
        provider: input.provider,
        eventId: input.eventId,
        type: input.type,
        payloadJson: input.payload as never,
        status: 'received',
        attempts: 0,
      })
      .orIgnore('ON CONSTRAINT webhook_events_delivery_unique')
      .returning('id')
      .execute();

    const created = (inserted.raw as { id: string }[])[0];
    if (created !== undefined) return { won: true, id: created.id };

    const existing = await this.rows.findOne({
      where: { provider: input.provider, eventId: input.eventId },
      select: { id: true },
    });
    if (existing === null) {
      throw new Error(
        `Webhook ${input.provider}/${input.eventId} was neither inserted nor found; this should be impossible.`,
      );
    }
    return { won: false, id: existing.id };
  }

  async settle(
    id: string,
    status: WebhookStatus,
    error: string | null = null,
  ): Promise<void> {
    await this.rows.update(
      { id },
      {
        status,
        error,
        processedAt: new Date(),
        // Incremented on every settlement, so a redriven handler's history is
        // visible. Deliveries are counted by rows; *attempts* are counted here.
        // `() => string` is what `QueryDeepPartialEntity` accepts for a raw
        // expression, so this is the column's own value plus one rather than a
        // number this process read and wrote back.
        attempts: () => 'attempts + 1',
      },
    );
  }

  findById(id: string): Promise<WebhookEventRow | null> {
    return this.rows.findOne({ where: { id } });
  }

  /** The console's log view. */
  list(options: { readonly status?: WebhookStatus; readonly limit?: number } = {}): Promise<
    WebhookEventRow[]
  > {
    return this.rows.find({
      ...(options.status === undefined ? {} : { where: { status: options.status } }),
      order: { receivedAt: 'DESC' },
      take: options.limit ?? 100,
    });
  }

  /**
   * Feature map §28's "fraud alerts", as a read model rather than a table.
   *
   * The payload is already stored and already signature-verified, so a
   * thirteenth table whose every row is a copy of one of these would be a
   * second thing to keep in step. Recorded as a PRD §12 open question: if Radar
   * alerts ever need to be *worked* — assigned, resolved — they become cases in
   * `modules/trust` rather than rows here.
   */
  async fraudAlerts(prefixes: readonly string[], limit: number): Promise<WebhookEventRow[]> {
    if (prefixes.length === 0) return [];
    const query = this.rows.createQueryBuilder('w');
    prefixes.forEach((prefix, index) => {
      const clause = `w.type LIKE :prefix${index}`;
      const parameters = { [`prefix${index}`]: `${prefix}%` };
      if (index === 0) query.where(clause, parameters);
      else query.orWhere(clause, parameters);
    });
    return query.orderBy('w.received_at', 'DESC').take(limit).getMany();
  }

  countFailed(since: Date): Promise<number> {
    return this.rows.countBy({ status: 'failed', receivedAt: Between(since, new Date()) });
  }

  /** Kept for the reconciliation report's "stuck" count. */
  countStuck(olderThan: Date): Promise<number> {
    return this.rows.countBy({ status: 'received', receivedAt: LessThanOrEqual(olderThan) });
  }
}
