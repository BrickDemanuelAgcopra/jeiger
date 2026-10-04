/**
 * `AUTH-6` and the export for Bee (P105b · `DATE-7`; ADR-161 §5).
 *
 * Erasure deletes the person's answers, every proposal naming them from
 * either side (a proposal is two people's, the `matches` rule — the match it
 * made is the `dating` contributor's) and their draw days. The invite list is
 * `bee_pilot`'s cohort, which `flag_cohorts` empties. The export is their
 * answers and their proposals: who, when, Bee's reason, and **their own**
 * answer — never the other person's, which the proposal never showed them.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { BeeStore } from './bee.store.js';

@Injectable()
export class BeeDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: BeeStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'bee',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    return { removed: await this.store.eraseUser(userId) };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [answers, proposals] = await Promise.all([
      this.store.answersOf([userId]),
      this.store.allProposalsOf(userId),
    ]);
    return {
      answers: (answers.get(userId) ?? []).map((answer) => ({
        questionKey: answer.questionKey,
        value: answer.value,
        answeredAt: answer.answeredAt.toISOString(),
      })),
      proposals: proposals.map((row) => {
        const mine = row.userA === userId;
        return {
          id: row.id,
          counterpartId: mine ? row.userB : row.userA,
          day: row.day,
          status: row.status,
          myDecision: mine ? row.decisionA : row.decisionB,
          rankedBy: row.rankedBy,
          reason: row.reason,
          matchId: row.matchId,
          expiresAt: row.expiresAt.toISOString(),
          createdAt: row.createdAt.toISOString(),
        };
      }),
    };
  }
}
