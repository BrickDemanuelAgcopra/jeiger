/**
 * Where a case goes — feature map §31's "routing, escalation" (`TS-1`).
 *
 * The *decision* is `routeCase()` in `@jeiger/contracts`: a pure function over
 * rows, so it can be reasoned about and tested with no database, exactly as
 * `evaluateEligibility` is. This class is the thin layer that fetches what that
 * function reads — the administrator's `trust.routing_rules` and the reason's
 * catalogue metadata — and nothing else.
 *
 * **A configuration failure does not lose the report.** If
 * `trust.routing_rules` cannot be read, routing falls back to no rules, which
 * is the entity's default desk at normal priority. That is the opposite
 * posture from `RestrictionService`, and deliberately so: failing closed here
 * would mean refusing to accept a report because a config row was unreachable,
 * and a report that is not accepted is a harm nobody hears about. The failure
 * is logged at `error`; the case still lands somewhere a human will see it.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  routeCase,
  type CaseEntityType,
  type CaseRouting,
  type CaseRoutingRule,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ReportReasonService } from '../reasons/report-reason.service.js';

export interface RoutingInput {
  readonly entityType: CaseEntityType;
  readonly reason: string;
  readonly reportCount: number;
}

@Injectable()
export class CaseRoutingService {
  private readonly logger = new Logger(CaseRoutingService.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly reasons: ReportReasonService,
  ) {}

  async route(input: RoutingInput): Promise<CaseRouting> {
    const [rules, metadata] = await Promise.all([
      this.rules(),
      this.reasons.metadataFor(input.reason),
    ]);

    return routeCase(rules, { ...input, metadata });
  }

  /**
   * How many reports raise a case to `urgent` on their own, or `null`.
   *
   * Read here rather than in `routeCase` because it is a *ceiling* applied
   * after routing rather than a routing input: a rule that already said
   * `urgent` should not be second-guessed, and a rule that said `low`
   * deliberately should not be overridden by a brigade. The service applies it
   * only when no rule decided.
   */
  async autoEscalateAt(): Promise<number | null> {
    try {
      return await this.config.get('trust.auto_escalate_report_count');
    } catch (error) {
      this.logger.error(`could not read trust.auto_escalate_report_count: ${messageOf(error)}`);
      return null;
    }
  }

  private async rules(): Promise<readonly CaseRoutingRule[]> {
    try {
      return await this.config.get('trust.routing_rules');
    } catch (error) {
      this.logger.error(
        `could not read trust.routing_rules; routing by entity type only: ${messageOf(error)}`,
      );
      return [];
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
