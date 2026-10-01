/**
 * Who answers each segment rule (P100e · `NET-1`; ADR-140 §2).
 *
 * A segment's rules are about rows four modules own — memberships
 * (`group_members`), check-ins and RSVPs (`rsvps`, `event_waitlist_entries`)
 * and interests (`profile_field_values`) — none of which this module may read.
 * So each owner registers a **resolver** for its rule kinds in its own
 * `onModuleInit`, the `BroadcastAudienceRegistry` arrangement:
 *
 * - `validate` — the part of a rule only the owner can judge (is this group
 *   one of the network's? is this event the subject's?), as field problems;
 * - `filter` — **which of these accounts** match. A resolver is handed
 *   candidates (a page of the subject's members) and narrows them; it is never
 *   asked to enumerate anybody, so no rule can reach past the subject's people.
 *
 * **Fails closed.** A rule nothing answers throws {@link UnknownSegmentRuleError}
 * — a segment that silently ignored a rule would message more people than its
 * name says. A second registration for a kind **warns and replaces** rather
 * than throwing: `api-worker` may instantiate a module twice, and a registry
 * that throws there takes the worker down at boot (q717).
 *
 * A dependency-free provider of the `@Global()` `NotificationModule`, so every
 * composition root that instantiates a resolver resolves it.
 */

import { Injectable, Logger } from '@nestjs/common';
import type {
  SegmentRule,
  SegmentRuleKind,
  SegmentRuleProblem,
  SegmentSubjectType,
} from '@jeiger/contracts';

/**
 * What a rule is asked within: the subject, and the groups whose rows count
 * for it — the group itself, or the network's active, approved groups **now**.
 */
export interface SegmentScope {
  readonly subjectType: SegmentSubjectType;
  readonly subjectId: string;
  readonly groupIds: readonly string[];
}

export interface SegmentRuleResolver {
  readonly kinds: readonly SegmentRuleKind[];
  /** The owner's own problems with one rule; `field` is relative to the rule (`groupIds`). */
  validate(scope: SegmentScope, rule: SegmentRule): Promise<readonly SegmentRuleProblem[]>;
  /** Which of `userIds` the rule matches at `now`. Never somebody not in `userIds`. */
  filter(
    scope: SegmentScope,
    rule: SegmentRule,
    userIds: readonly string[],
    now: Date,
  ): Promise<ReadonlySet<string>>;
}

export class UnknownSegmentRuleError extends Error {
  constructor(readonly kind: string) {
    super(`No module answers the segment rule "${kind}".`);
    this.name = 'UnknownSegmentRuleError';
  }
}

@Injectable()
export class SegmentRuleRegistry {
  private readonly logger = new Logger(SegmentRuleRegistry.name);
  private readonly resolvers = new Map<SegmentRuleKind, SegmentRuleResolver>();

  register(resolver: SegmentRuleResolver): void {
    for (const kind of resolver.kinds) {
      if (this.resolvers.has(kind)) {
        this.logger.warn(`segment rule "${kind}" registered twice; the later one answers`);
      }
      this.resolvers.set(kind, resolver);
    }
  }

  resolverFor(kind: SegmentRuleKind): SegmentRuleResolver {
    const resolver = this.resolvers.get(kind);
    if (resolver === undefined) throw new UnknownSegmentRuleError(kind);
    return resolver;
  }

  registeredKinds(): readonly SegmentRuleKind[] {
    return [...this.resolvers.keys()].toSorted();
  }

  /**
   * The accounts among `userIds` that every rule matches. Each rule is asked
   * only about the survivors of the one before, so a narrow first rule makes
   * the rest cheap, and the answer is the same in any order (an intersection).
   */
  async matching(
    scope: SegmentScope,
    rules: readonly SegmentRule[],
    userIds: readonly string[],
    now: Date,
  ): Promise<string[]> {
    let survivors = [...userIds];
    for (const rule of rules) {
      if (survivors.length === 0) break;
      // Sequential by design: each rule narrows what the next is asked about.
      // oxlint-disable-next-line no-await-in-loop -- a conjunction, narrowed rule by rule
      const matched = await this.resolverFor(rule.kind).filter(scope, rule, survivors, now);
      survivors = survivors.filter((userId) => matched.has(userId));
    }
    return survivors;
  }
}
