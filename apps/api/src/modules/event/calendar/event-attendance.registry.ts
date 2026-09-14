/**
 * The other ways a person attends an event (feature map §11's calendar; P48).
 *
 * `attending` and `past` were answered from `event_participants` alone, because
 * that was the only record of who is coming. P48's RSVPs are a second, and they
 * are `modules/rsvp`'s table, which this module may not read. So this is the
 * contributor pattern `ProfileStatRegistry` and `DataRightsRegistry` use: the
 * module that owns the record registers in its own `onModuleInit` and answers
 * "which events is this account attending".
 *
 * A registry rather than an injected port for one reason: `EventModule` also
 * runs inside `indexer`, which has no business constructing the RSVP module. A
 * process with no contributor lists participants only — which is exactly what
 * the indexer never asks for.
 *
 * **A contributor that throws is left out**, and the calendar still renders
 * from the participants: one module's outage must not empty somebody's diary.
 */

import { Injectable, Logger } from '@nestjs/common';

export interface EventAttendanceContributor {
  /** A name for the log line and the duplicate check — `rsvp`. */
  readonly name: string;
  /** Ids of events this account has said it is attending, in any order. */
  eventIdsFor(userId: string): Promise<readonly string[]>;
}

@Injectable()
export class EventAttendanceRegistry {
  private readonly logger = new Logger(EventAttendanceRegistry.name);
  private readonly contributors = new Map<string, EventAttendanceContributor>();

  register(contributor: EventAttendanceContributor): void {
    if (this.contributors.has(contributor.name)) {
      throw new Error(`Event attendance source "${contributor.name}" is already registered.`);
    }
    this.contributors.set(contributor.name, contributor);
  }

  /** Every contributed event id for this account, de-duplicated. */
  async eventIdsFor(userId: string): Promise<string[]> {
    const answers = await Promise.all(
      [...this.contributors.values()].map(async (contributor) => {
        try {
          return await contributor.eventIdsFor(userId);
        } catch (error) {
          this.logger.error(
            `attendance source "${contributor.name}" could not answer for ${userId}: ` +
              (error instanceof Error ? error.message : String(error)),
          );
          return [];
        }
      }),
    );
    return [...new Set(answers.flat())];
  }
}
