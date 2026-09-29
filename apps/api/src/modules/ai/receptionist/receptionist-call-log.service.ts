/**
 * The business's view of its receptionist's calls (P99a · `AIP-1`; feature map
 * §23 "message taking", "lead qualification", "call analytics"): the log, one
 * call, blocking a caller, and a few days' figures.
 *
 * Reading is never gated beyond the route's permission — what the
 * receptionist already took belongs to the business whether or not it still
 * pays for more (ADR-089 §2). The caller's number is opened for the call log
 * because a message is useless without a number to call back; past retention
 * it is gone and the log says so.
 *
 * **Blocking is by blind index**: a business blocks "the caller of this
 * call", and the list stores only the index — never a list of numbers.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  RECEPTIONIST_OUTCOMES,
  ReceptionistAnalyticsQuerySchema,
  ReceptionistCallListQuerySchema,
  type ReceptionistAnalytics,
  type ReceptionistCallDetail,
  type ReceptionistCallList,
  type ReceptionistCallSummary,
  type ReceptionistOutcome,
} from '@jeiger/contracts';

import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import { ReceptionistRejectedError, parse } from './receptionist.errors.js';
import { ReceptionistStore, type ReceptionistCallRow } from './receptionist.store.js';

const DEFAULT_PAGE = 25;
const DEFAULT_DAYS = 30;

@Injectable()
export class ReceptionistCallLogService {
  constructor(
    private readonly store: ReceptionistStore,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
  ) {}

  async list(businessId: string, rawQuery: unknown): Promise<ReceptionistCallList> {
    const query = parse(ReceptionistCallListQuerySchema, rawQuery ?? {});
    const limit = query.limit ?? DEFAULT_PAGE;
    const rows = await this.store.listCalls(businessId, {
      outcome: query.outcome,
      before: query.before === undefined ? undefined : new Date(query.before),
      limit: limit + 1,
    });
    const page = rows.slice(0, limit);
    const blocked = await this.store.blockedAmong(
      businessId,
      page.flatMap((row) => (row.callerIndex === null ? [] : [row.callerIndex])),
    );
    return {
      calls: page.map((row) => this.summaryOf(row, blocked)),
      next: rows.length > limit ? (page.at(-1)?.startedAt.toISOString() ?? null) : null,
    };
  }

  async detail(businessId: string, callId: string): Promise<ReceptionistCallDetail> {
    const row = await this.own(businessId, callId);
    const blocked = await this.store.blockedAmong(
      businessId,
      row.callerIndex === null ? [] : [row.callerIndex],
    );
    return {
      ...this.summaryOf(row, blocked),
      message: row.message,
      lead: [...row.lead],
      links: [...row.links],
      skills: [...row.skills],
      turns: [...(row.state?.history ?? [])],
      transcript: row.transcript,
      summary: row.summary,
      recording:
        row.recordingRef === null ? 'none' : row.recordingDeletedAt === null ? 'kept' : 'deleted',
      redacted: row.redactedAt !== null,
    };
  }

  /** Refuse this call's caller from now on. Never gated. */
  async block(businessId: string, callId: string, actorId: string): Promise<void> {
    const row = await this.own(businessId, callId);
    if (row.callerIndex === null) {
      throw new ReceptionistRejectedError(
        'caller_unknown',
        'This caller withheld their number, or the call is past retention, so it cannot be blocked.',
      );
    }
    await this.store.block(businessId, row.callerIndex, actorId);
  }

  async unblock(businessId: string, callId: string): Promise<void> {
    const row = await this.own(businessId, callId);
    if (row.callerIndex === null) {
      throw new ReceptionistRejectedError(
        'caller_unknown',
        'This call carries no number to unblock.',
      );
    }
    await this.store.unblock(businessId, row.callerIndex);
  }

  async analytics(
    businessId: string,
    rawQuery: unknown,
    now = new Date(),
  ): Promise<ReceptionistAnalytics> {
    const days = parse(ReceptionistAnalyticsQuerySchema, rawQuery ?? {}).days ?? DEFAULT_DAYS;
    const since = new Date(now.getTime() - days * 86_400_000);
    const counts = await this.store.outcomeCounts(businessId, since);
    const byOutcome = Object.fromEntries(
      RECEPTIONIST_OUTCOMES.map((outcome) => [outcome, 0]),
    ) as Record<ReceptionistOutcome, number>;
    let calls = 0;
    let seconds = 0;
    for (const count of counts) {
      calls += count.calls;
      seconds += count.seconds;
      if (count.outcome !== null) byOutcome[count.outcome] += count.calls;
    }
    return { days, calls, minutes: Math.round(seconds / 60), byOutcome };
  }

  private async own(businessId: string, callId: string): Promise<ReceptionistCallRow> {
    const row = await this.store.callById(callId);
    if (row === null || row.businessId !== businessId) {
      throw new ReceptionistRejectedError('not_found', 'Not found.');
    }
    return row;
  }

  private summaryOf(
    row: ReceptionistCallRow,
    blocked: ReadonlySet<string>,
  ): ReceptionistCallSummary {
    return {
      id: row.id,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
      durationSeconds: row.durationSeconds,
      status: row.status,
      outcome: row.outcome,
      callerNumber:
        row.callerPhoneEncrypted === null
          ? null
          : this.vault.open('receptionist_calls.caller_phone', row.callerPhoneEncrypted),
      callerName: row.callerName,
      language: row.language,
      hasMessage: row.message !== null,
      blocked: row.callerIndex !== null && blocked.has(row.callerIndex),
    };
  }
}
