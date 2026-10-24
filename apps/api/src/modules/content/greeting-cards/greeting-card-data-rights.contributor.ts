/**
 * An account's greeting cards under AUTH-6 (TASK-176 · `EVT-17`): exported
 * as written, erased with the account — their links stop with them.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { GreetingCardRow } from './greeting-card.entity.js';

export interface GreetingCardExportSection {
  readonly cards: {
    readonly id: string;
    readonly message: string;
    readonly toName: string | null;
    readonly fromName: string | null;
    readonly status: string;
    readonly createdAt: string;
  }[];
}

@Injectable()
export class GreetingCardDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    @InjectRepository(GreetingCardRow) private readonly cards: Repository<GreetingCardRow>,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'greeting-cards',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const result = await this.cards.delete({ ownerUserId: userId });
    return { removed: { greeting_cards: result.affected ?? 0 } };
  }

  private async exportFor(userId: string): Promise<GreetingCardExportSection> {
    const rows = await this.cards.find({
      where: { ownerUserId: userId },
      order: { createdAt: 'ASC' },
    });
    return {
      cards: rows.map((row) => ({
        id: row.id,
        message: row.message,
        toName: row.toName,
        fromName: row.fromName,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
