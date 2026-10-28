/**
 * An account's Canva connection and designs under AUTH-6 (TASK-177 ·
 * `EVT-18`): exported without any token, erased with the account after the
 * refresh token is revoked at Canva (best effort).
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { CanvaService } from './canva.service.js';

@Injectable()
export class CanvaDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly canva: CanvaService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'canva',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.canva.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const removed = await this.canva.erase(userId);
    return { removed: { canva_connections: removed.connections, canva_designs: removed.designs } };
  }
}
