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
import { DataSource, type EntityManager } from 'typeorm';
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

  /** The participant's newest round, for the organizer's notification. */
  async latestRound(participantId: string): Promise<ProposalRoundRow | undefined> {
    return (
      (await this.dataSource
        .getRepository(ProposalRoundRow)
        .findOne({ where: { participantId }, order: { roundNo: 'DESC' } })) ?? undefined
    );
  }
}
