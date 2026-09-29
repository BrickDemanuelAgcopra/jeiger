/**
 * What the AI receptionist erases and exports for one account (`AUTH-6`;
 * P99a · `AIP-1`).
 *
 * **A caller is a number, never an account.** A call is keyed by the number it
 * came from, sealed, and nothing links it to a JEIGER account — the
 * Restaurant Suite's position for a guest known only by a number (P81, P97b).
 * So an account's erasure cannot reach calls it may have made; what reaches
 * them is `receptionist.retention`, which erases every call's words and number
 * after `transcriptDays` whoever made it (PRD §12 q895).
 *
 * What *is* the account's is **staff attribution**: which team member saved a
 * business's receptionist settings, bought its number or blocked a caller.
 * Erasure forgets who (the rows are the business's and stay, `retained`), and
 * the export lists what they did.
 *
 * In `api-worker.module.ts` with `ReceptionistModule`, because a module absent
 * there is a module whose rows survive an erasure, silently.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { ReceptionistStore } from './receptionist.store.js';

@Injectable()
export class ReceptionistDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: ReceptionistStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'receptionist',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  async erase(userId: string): Promise<ErasureOutcome> {
    const retained = await this.store.transaction(async (manager) =>
      this.store.forgetStaff(userId, manager),
    );
    return { removed: { postgres: 0 }, retained: { postgres: retained } };
  }

  async exportFor(userId: string): Promise<unknown> {
    return this.store.staffActsOf(userId);
  }
}
