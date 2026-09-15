/**
 * What other modules know about a group and about an organizer (`GRP-4`; P50 ·
 * TASK-050; ADR-058).
 *
 * §10's "Group statistics" and "quality score" are this module's read models,
 * and half of what feeds them is not this module's to read: events and their
 * reviews are `modules/event`'s, attendance is `modules/rsvp`'s. So this is the
 * registry pattern `EventAttendanceRegistry` uses — the module that holds the
 * facts registers in its own `onModuleInit` and answers about its own rows, and
 * a composition root without it (the indexer) resolves.
 *
 * ## A contributor that throws **aborts** the refresh
 *
 * The opposite of `EventAttendanceRegistry`, and deliberately: a calendar with
 * one source missing is a shorter calendar, but a reputation computed with the
 * events source missing is an organizer with no events — a wrong score, and a
 * Super Organizer badge revoked on an outage. So `groupSignals` and
 * `organizerSignals` reject, and the job keeps yesterday's row.
 */

import { Injectable } from '@nestjs/common';
import {
  addOrganizerSignals,
  EMPTY_ORGANIZER_SIGNALS,
  type OrganizerSignals,
} from '@jeiger/contracts';

/** A group's figures other modules supply. Counts add across contributors. */
export interface GroupSignals {
  readonly eventsUpcoming: number;
  readonly eventsPast: number;
  readonly eventsCancelled: number;
  readonly attendance: number;
}

export const EMPTY_GROUP_SIGNALS: GroupSignals = {
  eventsUpcoming: 0,
  eventsPast: 0,
  eventsCancelled: 0,
  attendance: 0,
};

export interface GroupSignalContributor {
  /** A name for the error message and the duplicate check. */
  readonly name: string;
  groupSignals?(groupId: string, now: Date): Promise<Partial<GroupSignals>>;
  /** Everything about events or groups this person ran since `since`. */
  organizerSignals?(userId: string, since: Date, now: Date): Promise<Partial<OrganizerSignals>>;
  /** Accounts this contributor knows to organize something — the reputation job's population. */
  organizerIds?(): Promise<readonly string[]>;
}

@Injectable()
export class GroupSignalRegistry {
  private readonly contributors = new Map<string, GroupSignalContributor>();

  register(contributor: GroupSignalContributor): void {
    if (this.contributors.has(contributor.name)) {
      throw new Error(`Group signal source "${contributor.name}" is already registered.`);
    }
    this.contributors.set(contributor.name, contributor);
  }

  names(): string[] {
    return [...this.contributors.keys()].toSorted();
  }

  /** Summed across contributors. Rejects if any contributor does — see the header. */
  async groupSignals(groupId: string, now: Date): Promise<GroupSignals> {
    const answers = await Promise.all(
      [...this.contributors.values()].map(async (contributor): Promise<Partial<GroupSignals>> =>
        contributor.groupSignals === undefined
          ? {}
          : this.named(contributor.name, contributor.groupSignals(groupId, now)),
      ),
    );
    return answers.reduce<GroupSignals>(
      (total, answer) => ({
        eventsUpcoming: total.eventsUpcoming + (answer.eventsUpcoming ?? 0),
        eventsPast: total.eventsPast + (answer.eventsPast ?? 0),
        eventsCancelled: total.eventsCancelled + (answer.eventsCancelled ?? 0),
        attendance: total.attendance + (answer.attendance ?? 0),
      }),
      EMPTY_GROUP_SIGNALS,
    );
  }

  /** Summed across contributors. Rejects if any contributor does — see the header. */
  async organizerSignals(userId: string, since: Date, now: Date): Promise<OrganizerSignals> {
    const answers = await Promise.all(
      [...this.contributors.values()].map(async (contributor) =>
        contributor.organizerSignals === undefined
          ? {}
          : this.named(contributor.name, contributor.organizerSignals(userId, since, now)),
      ),
    );
    return answers.reduce<OrganizerSignals>(addOrganizerSignals, EMPTY_ORGANIZER_SIGNALS);
  }

  /** Every organizer any contributor knows, de-duplicated. Rejects like the others. */
  async organizerIds(): Promise<string[]> {
    const answers = await Promise.all(
      [...this.contributors.values()].map(async (contributor) =>
        contributor.organizerIds === undefined
          ? []
          : this.named(contributor.name, contributor.organizerIds()),
      ),
    );
    return [...new Set(answers.flat())].toSorted();
  }

  private async named<T>(name: string, answer: Promise<T>): Promise<T> {
    try {
      return await answer;
    } catch (error) {
      throw new Error(
        `group signal source "${name}" could not answer: ` +
          (error instanceof Error ? error.message : String(error)),
        { cause: error },
      );
    }
  }
}
