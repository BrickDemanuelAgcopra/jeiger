/**
 * Every read and write of `cost_share_schemes`, `event_cost_shares`,
 * `event_state_transitions` and `proposal_rounds`. Nothing outside this module
 * reads them.
 *
 * Writes that belong to a negotiation move take the caller's `EntityManager`,
 * because the move is one transaction across two modules' tables: the event row
 * locked through `EVENT_NEGOTIATION`, the terms and the log here.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import type { CostShareEventType, CostShareScheme } from '@jeiger/contracts';

import {
  CostShareSchemeRow,
  EventCostShareRow,
  EventStateTransitionRow,
  ProposalRoundRow,
} from './entities/cost-share.entity.js';

export interface NewTransition {
  readonly eventId: string;
  readonly subject: 'event' | 'participant';
  readonly participantId: string | null;
  readonly fromState: string;
  readonly toState: string;
  readonly trigger: string;
  readonly actorKind: EventStateTransitionRow['actorKind'];
  readonly at: Date;
}

export interface NewProposalRound {
  readonly eventId: string;
  readonly participantId: string;
  readonly roundNo: number;
  readonly proposedPct: number | null;
  readonly proposedStartsAt: Date | null;
  readonly proposedVenueId: string | null;
  /** P47: when the organizer's window on it closes. */
  readonly expiresAt: Date;
}

/** How a round ended (P47). `decidedBy` only for a person's decision. */
export interface RoundDecision {
  readonly status: Exclude<ProposalRoundRow['status'], 'pending'>;
  readonly decidedBy: string | null;
  readonly decidedAt: Date;
}

export type SchemePatch = Partial<
  Pick<CostShareSchemeRow, 'label' | 'enabled' | 'enabledRegions' | 'position' | 'featureKey'>
> & { readonly updatedBy: string };

@Injectable()
export class CostShareStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /*
   * ------------------------------------------------------------------ schemes
   */

  async schemesFor(eventType: CostShareEventType): Promise<CostShareSchemeRow[]> {
    return this.dataSource
      .getRepository(CostShareSchemeRow)
      .find({ where: { eventType }, order: { position: 'ASC', code: 'ASC' } });
  }

  async allSchemes(): Promise<CostShareSchemeRow[]> {
    return this.dataSource
      .getRepository(CostShareSchemeRow)
      .find({ order: { eventType: 'ASC', position: 'ASC', code: 'ASC' } });
  }

  async schemeById(id: string, manager?: EntityManager): Promise<CostShareSchemeRow | undefined> {
    return (
      (await this.manager(manager).getRepository(CostShareSchemeRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async schemeByCode(
    eventType: CostShareEventType,
    code: CostShareScheme,
  ): Promise<CostShareSchemeRow | undefined> {
    return (
      (await this.dataSource
        .getRepository(CostShareSchemeRow)
        .findOne({ where: { eventType, code } })) ?? undefined
    );
  }

  async updateScheme(
    id: string,
    patch: SchemePatch,
    manager: EntityManager,
  ): Promise<CostShareSchemeRow | undefined> {
    const repository = manager.getRepository(CostShareSchemeRow);
    await repository.update({ id }, patch);
    return (await repository.findOne({ where: { id } })) ?? undefined;
  }

  /*
   * -------------------------------------------------------------------- terms
   */

  async termsFor(eventId: string, manager?: EntityManager): Promise<EventCostShareRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(EventCostShareRow)
        .findOne({ where: { eventId } })) ?? undefined
    );
  }

  async saveTerms(
    terms: Omit<EventCostShareRow, 'createdAt' | 'updatedAt'>,
    manager: EntityManager,
  ): Promise<void> {
    await manager
      .getRepository(EventCostShareRow)
      .upsert({ ...terms, updatedAt: new Date() }, { conflictPaths: ['eventId'] });
  }

  /*
   * -------------------------------------------------------------- transitions
   */

  /**
   * The terms of several events at once — §40's Cost-Share Proposals list
   * (P55). Unknown ids are absent, which the console renders as "no scheme
   * chosen" rather than as a missing row.
   */
  async termsForEvents(
    eventIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, EventCostShareRow>> {
    if (eventIds.length === 0) return new Map();
    const rows = await this.manager(manager)
      .getRepository(EventCostShareRow)
      .find({ where: { eventId: In([...eventIds]) } });
    return new Map(rows.map((row) => [row.eventId, row]));
  }

  /**
   * How many rounds each event has used — the number §40's list shows against
   * `event.counter_proposal_max_rounds` (P55).
   *
   * The **highest round number reached by any one participant**, not the row
   * count: PDD §8.2 bounds the loop per participant, so an event with two
   * participants who have each countered once is at round 1 and not round 2.
   * Counting rows would tell an operator a negotiation was further along than
   * it is.
   */
  async roundCountsForEvents(
    eventIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, number>> {
    if (eventIds.length === 0) return new Map();
    const rows = await this.manager(manager)
      .getRepository(ProposalRoundRow)
      .createQueryBuilder('r')
      .select('r.event_id', 'eventId')
      .addSelect('max(r.round_no)::int', 'rounds')
      .where('r.event_id IN (:...ids)', { ids: [...eventIds] })
      .groupBy('r.event_id')
      .getRawMany<{ eventId: string; rounds: number }>();
    return new Map(rows.map((row) => [row.eventId, row.rounds]));
  }

  async appendTransitions(rows: readonly NewTransition[], manager: EntityManager): Promise<void> {
    if (rows.length === 0) return;
    await manager.getRepository(EventStateTransitionRow).insert(rows.map((row) => ({ ...row })));
  }

  async transitionsFor(eventId: string): Promise<EventStateTransitionRow[]> {
    return this.dataSource
      .getRepository(EventStateTransitionRow)
      .find({ where: { eventId }, order: { id: 'ASC' } });
  }

  /*
   * ------------------------------------------------------------------- rounds
   */

  /** How many rounds this participant has opened — the next one is this plus one. */
  async roundCount(participantId: string, manager?: EntityManager): Promise<number> {
    return this.manager(manager)
      .getRepository(ProposalRoundRow)
      .count({ where: { participantId } });
  }

  async openRound(round: NewProposalRound, manager: EntityManager): Promise<string> {
    const saved = await manager
      .getRepository(ProposalRoundRow)
      .save(manager.getRepository(ProposalRoundRow).create({ ...round, kind: 'counter' }));
    return saved.id;
  }

  /** One round of this event, locked (P47). Call inside the event-locked transaction. */
  async roundForUpdate(
    eventId: string,
    roundId: string,
    manager: EntityManager,
  ): Promise<ProposalRoundRow | undefined> {
    return (
      (await manager
        .getRepository(ProposalRoundRow)
        .findOne({ where: { id: roundId, eventId }, lock: { mode: 'pessimistic_write' } })) ??
      undefined
    );
  }

  async roundById(roundId: string): Promise<ProposalRoundRow | undefined> {
    return (
      (await this.dataSource.getRepository(ProposalRoundRow).findOne({ where: { id: roundId } })) ??
      undefined
    );
  }

  /** Close a pending round. Answers whether it was still pending. */
  async decideRound(
    roundId: string,
    decision: RoundDecision,
    manager: EntityManager,
  ): Promise<boolean> {
    const result = await manager
      .getRepository(ProposalRoundRow)
      .update({ id: roundId, status: 'pending' }, { ...decision });
    return (result.affected ?? 0) > 0;
  }

  /** Every round on the event, oldest first — the response console. */
  async roundsForEvent(eventId: string, manager?: EntityManager): Promise<ProposalRoundRow[]> {
    return this.manager(manager)
      .getRepository(ProposalRoundRow)
      .find({ where: { eventId }, order: { createdAt: 'ASC', roundNo: 'ASC' } });
  }

  async pendingRoundsFor(eventId: string, manager?: EntityManager): Promise<ProposalRoundRow[]> {
    return this.manager(manager)
      .getRepository(ProposalRoundRow)
      .find({ where: { eventId, status: 'pending' }, order: { createdAt: 'ASC' } });
  }

  /** Erasure: forget who decided, keep the decision. Answers how many rows changed. */
  async forgetDecider(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager
      .getRepository(ProposalRoundRow)
      .update({ decidedBy: userId }, { decidedBy: null });
    return result.affected ?? 0;
  }

  async roundsDecidedBy(userId: string): Promise<ProposalRoundRow[]> {
    return this.dataSource
      .getRepository(ProposalRoundRow)
      .find({ where: { decidedBy: userId }, order: { decidedAt: 'ASC' } });
  }

  /** The participant's newest round, for the organizer's notification. */
  async latestRound(participantId: string): Promise<ProposalRoundRow | undefined> {
    return (
      (await this.dataSource
        .getRepository(ProposalRoundRow)
        .findOne({ where: { participantId }, order: { roundNo: 'DESC' } })) ?? undefined
    );
  }
}
