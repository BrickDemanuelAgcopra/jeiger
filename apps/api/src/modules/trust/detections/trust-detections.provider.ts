/** `TRUST_DETECTIONS`, answered from the case store directly. See the port. */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { CaseEvidence } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { CaseRoutingService } from '../cases/case-routing.service.js';
import { CaseStore } from '../cases/case.store.js';
import type {
  FiledTrustDetection,
  TrustDetectionInput,
  TrustDetectionsPort,
} from './trust-detections.port.js';

@Injectable()
export class TrustDetectionsProvider implements TrustDetectionsPort {
  private readonly logger = new Logger(TrustDetectionsProvider.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly cases: CaseStore,
    private readonly routing: CaseRoutingService,
    private readonly config: ConfigStore,
  ) {}

  async open(input: TrustDetectionInput): Promise<FiledTrustDetection> {
    const routing = await this.routing.route({
      entityType: input.entityType,
      reason: input.reason,
      reportCount: 0,
    });

    return this.dataSource.transaction(async (manager) => {
      const existing = await this.cases.findOpenFor(input.entityType, input.entityId, manager);
      const opened =
        existing ??
        (await this.cases.openOrAttach(
          {
            entityType: input.entityType,
            entityId: input.entityId,
            reporterId: null,
            reasonId: input.reason,
            priority: routing.priority,
            queue: routing.queue,
            tier: routing.tier,
          },
          manager,
        ));

      const at = new Date().toISOString();
      const entries: CaseEvidence[] = [
        {
          kind: 'text',
          refId: null,
          value: `[${input.detector}] ${input.note}`,
          addedBy: null,
          addedAt: at,
        },
        ...(input.evidence ?? []).map((entry) => ({
          kind: entry.kind,
          refId: entry.refId ?? null,
          value: entry.value,
          addedBy: null,
          addedAt: at,
        })),
      ];

      const max = await this.config.get('trust.evidence_max_items');
      const held = await this.cases.evidenceCount(opened.id, manager);
      const room = Math.max(0, max - held);
      if (room < entries.length) {
        this.logger.warn(
          `case ${opened.id} is at its evidence ceiling; ${entries.length - room} detection entr${entries.length - room === 1 ? 'y was' : 'ies were'} dropped`,
        );
      }
      if (room > 0) await this.cases.appendEvidence(opened.id, entries.slice(0, room), manager);

      return { caseId: opened.id, opened: existing === null };
    });
  }
}
