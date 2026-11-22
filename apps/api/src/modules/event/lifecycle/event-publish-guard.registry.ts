/**
 * What another module may refuse a publish (Send) for — TASK-241d (`EVT-22`,
 * PRD §12 q1348, ADR-180 §5).
 *
 * The event module may not read another module's tables, and the module that
 * owns a precondition (the restaurant's court payment) already depends on this
 * one, so it registers here rather than this module importing it — the
 * `EventAttendanceRegistry` shape. A contributor answers `null` (no objection)
 * or the refusal; a contributor that throws is logged and **does not refuse**:
 * an outage of an extra must not stop invitations, and every contributor's own
 * service still guards its money.
 */

import { Injectable, Logger } from '@nestjs/common';

export interface EventPublishRefusal {
  /** A closed word the form maps to a sentence (`facility_payment_due`). */
  readonly reason: string;
  readonly field: string;
  readonly message: string;
}

export interface EventPublishGuard {
  readonly name: string;
  refusal(eventId: string): Promise<EventPublishRefusal | null>;
}

@Injectable()
export class EventPublishGuardRegistry {
  private readonly logger = new Logger(EventPublishGuardRegistry.name);
  private readonly guards = new Map<string, EventPublishGuard>();

  /** Warn and replace on a duplicate: a root may build a module twice (q717). */
  register(guard: EventPublishGuard): void {
    if (this.guards.has(guard.name)) {
      this.logger.warn(`publish guard "${guard.name}" registered twice; the later one stands`);
    }
    this.guards.set(guard.name, guard);
  }

  /** The first refusal any contributor gives, in registration order, or `null`. */
  async refusalFor(eventId: string): Promise<EventPublishRefusal | null> {
    for (const guard of this.guards.values()) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- in order, the first refusal wins
        const refusal = await guard.refusal(eventId);
        if (refusal !== null) return refusal;
      } catch (error) {
        this.logger.error(
          `publish guard "${guard.name}" could not answer for ${eventId}: ` +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    return null;
  }
}
