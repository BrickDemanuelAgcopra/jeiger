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
  /**
   * P87c · `EVT-10`: the other direction — which of these accounts is this
   * contributor's record of one event's attendees. An **optional hook** rather
   * than a second registry, the P50 rule: one more answer about the subject
   * this registry already owns. A contributor that does not implement it
   * claims nobody.
   *
   * Asked by Instant Match, where "is this person at this event" decides
   * whether two strangers may be introduced — so unlike
   * {@link EventAttendanceRegistry.eventIdsFor}, a failure here is **not**
   * swallowed (see {@link EventAttendanceRegistry.attendingAmong}).
   */
  attendingAmong?(eventId: string, userIds: readonly string[]): Promise<readonly string[]>;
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

  /**
   * Which of `userIds` a contributor records as attending `eventId`.
   *
   * **A contributor that throws fails the whole question**, which is the
   * opposite of `eventIdsFor` above and is deliberate: an empty diary is a
   * thin page, while an empty attendee list is a refusal that reads like
   * "you are not on the list" to somebody standing in the room. The caller
   * turns a rejection into "unavailable right now"
   * (`GroupSignalRegistry`'s posture, and `SwipeService`'s for a block list).
   */
  async attendingAmong(eventId: string, userIds: readonly string[]): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const asked = new Set(userIds);
    const answers = await Promise.all(
      [...this.contributors.values()].map(async (contributor) =>
        contributor.attendingAmong === undefined
          ? []
          : contributor.attendingAmong(eventId, [...asked]),
      ),
    );
    return new Set(answers.flat().filter((userId) => asked.has(userId)));
  }
}
