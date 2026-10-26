/**
 * Who a broadcast reaches, answered by the module that owns the people
 * (P88a · `NOT-1`; ADR-112 §2).
 *
 * The notification module sends a broadcast and keeps its campaign record,
 * but a group's members are `group_members` and an event's attendees are
 * `rsvps` and `event_waitlist_entries` — tables CLAUDE.md's module rule says
 * this module may never read. So each owner registers a **source** for its
 * subject type in its own `onModuleInit`, the `DataRightsRegistry` shape, and
 * everything this module needs about a subject is one of its methods:
 *
 * - `describe` — whether the subject exists, and what a recipient calls it;
 * - `mayBroadcast` — the owner's own authorization rule (a group asks
 *   `permission.group.broadcast`, an event asks `EVENT_RSVPS.roleOf`), so no
 *   role or permission is interpreted here;
 * - `count`, `page` — the audience, paged by a **keyset** on the account id,
 *   because an offset page over a table being written skips people (P82a);
 * - `among` — which of some accounts are in the subject's population at all,
 *   which is how a custom segment is checked;
 * - `exportColumns`, `exportCells` — the owner's own columns for the export.
 *
 * **Fails closed.** A subject type nothing registered is refused, and a source
 * that throws propagates: a broadcast is sent to the people a source *said*
 * were in the audience, and a guess — nobody, or everybody — is worse than a
 * retried job or an error on the organizer's screen.
 *
 * A provider of the `@Global()` `NotificationModule` with no dependencies of its
 * own, so every composition root that instantiates a contributor (api-core,
 * api-worker, the indexer) resolves it. `network` registers here in TASK-100b
 * (networks themselves are TASK-100a's; PRD §12 q690).
 */

import { Injectable } from '@nestjs/common';
import type { BroadcastAudienceKind, BroadcastSubjectType } from '@jeiger/contracts';

/**
 * Every audience but `custom`, which is a list of people rather than a rule,
 * and `segment`, which is a saved rule over `members` (P100e).
 */
export type BroadcastRuleAudience = Exclude<BroadcastAudienceKind, 'custom' | 'segment'>;

export interface BroadcastSubjectDescription {
  /** What a recipient calls the subject: the group's or the event's name. */
  readonly name: string;
  /**
   * `'platform'` when a broadcast about this subject is the platform speaking
   * rather than the person pressing Send — an **official** event (P88f, PRD §12
   * q703). The sender then goes out under {@link PLATFORM_SENDER_NAME}, frozen
   * on the row at send like every other name, so the push, the inbox copy and
   * the recipient's page never name the staff member. Absent means the
   * sender's own display name, the behaviour before this field existed.
   */
  readonly sentAs?: 'platform';
}

/**
 * The name a broadcast the platform sends goes out under. One English string,
 * not a brand-scoped or localised one: no document names the platform's
 * display name as a config key (PRD §12 q707).
 */
export const PLATFORM_SENDER_NAME = 'JEIGER Community';

export interface BroadcastAudiencePage {
  /** Account ids, ascending — the keyset order. */
  readonly userIds: readonly string[];
  /**
   * TASK-174 (q1281): people on this page with no account — a Meetup's emailed
   * guests — reached by email alone with `events.broadcast_contact`. Not
   * recorded as recipients (that table names accounts).
   */
  readonly contacts?: readonly BroadcastContact[];
  /** The last key of this page, or `null` when the audience is exhausted. */
  readonly nextCursor: string | null;
}

export interface BroadcastContact {
  /** The owner's own id for them, for the notification's idempotency. */
  readonly key: string;
  readonly email: string;
  readonly displayName: string;
  /** The bare subject link the message carries — never a token (q1281). */
  readonly link: string;
}

/**
 * TASK-174 (q1281): a subject's own rules on top of the throttles — a Meetup's
 * lifetime cap and its spam guard, and the `can()` key its blasts need.
 */
export interface BroadcastSubjectRules {
  readonly capability: 'event.blast' | null;
  /** The most broadcasts this subject may ever have; `null` = no lifetime cap. */
  readonly maxEver: number | null;
  /** Refused while more than `max` invitees have not answered. */
  readonly unanswered: { readonly count: number; readonly max: number } | null;
}

export interface BroadcastAudienceSource {
  readonly subjectType: BroadcastSubjectType;
  /** `null` for an id that names no subject this type can address. */
  describe(subjectId: string): Promise<BroadcastSubjectDescription | null>;
  /** The owner's rule for who may broadcast to this subject. */
  mayBroadcast(userId: string, subjectId: string): Promise<boolean>;
  count(subjectId: string, audience: BroadcastRuleAudience): Promise<number>;
  /** Up to `limit` account ids after `cursor` (exclusive), ascending. */
  page(
    subjectId: string,
    audience: BroadcastRuleAudience,
    cursor: string | null,
    limit: number,
  ): Promise<BroadcastAudiencePage>;
  /** Which of `userIds` belong to the subject's population (anyone a rule audience could name). */
  among(subjectId: string, userIds: readonly string[]): Promise<ReadonlySet<string>>;
  /** The owner's own export columns, after `user_id` and `display_name`. */
  readonly exportColumns: readonly string[];
  /** One row of cells per account, in `exportColumns` order. Absent = no longer in the population. */
  exportCells(
    subjectId: string,
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly (string | number | null)[]>>;
  /**
   * P100e: the groups whose rows a saved segment's rules are asked about —
   * the group itself, or a network's active, approved groups **now**. Absent
   * on a subject a segment cannot be saved over (an event).
   */
  segmentScope?(subjectId: string): Promise<readonly string[]>;
  /** TASK-174: rules this subject adds; absent or `null` = none. */
  subjectRules?(subjectId: string): Promise<BroadcastSubjectRules | null>;
}

/** Thrown for a subject type no module registered — the caller answers 404. */
export class UnknownBroadcastSubjectError extends Error {
  constructor(readonly subjectType: string) {
    super(`No module answers broadcasts about "${subjectType}".`);
    this.name = 'UnknownBroadcastSubjectError';
  }
}

@Injectable()
export class BroadcastAudienceRegistry {
  private readonly sources = new Map<BroadcastSubjectType, BroadcastAudienceSource>();

  register(source: BroadcastAudienceSource): void {
    if (this.sources.has(source.subjectType)) {
      throw new Error(`A broadcast source for "${source.subjectType}" is already registered.`);
    }
    this.sources.set(source.subjectType, source);
  }

  /** The source for a subject type; throws {@link UnknownBroadcastSubjectError} when none is registered. */
  sourceFor(subjectType: BroadcastSubjectType): BroadcastAudienceSource {
    const source = this.sources.get(subjectType);
    if (source === undefined) throw new UnknownBroadcastSubjectError(subjectType);
    return source;
  }

  /** The subject types something registered, for a boot-time assertion and the tests. */
  registeredTypes(): readonly BroadcastSubjectType[] {
    return [...this.sources.keys()].toSorted();
  }
}
