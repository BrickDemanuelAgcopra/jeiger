/**
 * Who answers each audience rule (P101g · `ADS-3`; ADR-145 §1) — the P100e
 * segment-resolver shape, turned to face one viewer.
 *
 * Each module that owns a rule's fact registers a resolver for its kinds
 * (`social` follows, `content` reviews, `restaurant` visits, `services` quote
 * requests; `ads` itself answers retargeting). The registry is
 * dependency-free, and a kind registered twice is answered by the later
 * resolver (with a warning), as segments are.
 *
 * Unlike a segment, an audience is **never enumerated**: a serve asks "does
 * this one viewer match?" and nothing else — there is no page of candidates,
 * no count and no list, so no rule can say who is in an audience. Two rules
 * hold for every resolver, and the registry enforces both rather than trusting
 * each owner:
 *
 * - a **personal** rule (`AD_AUDIENCE_RULES[kind].personal`) is never asked
 *   about a signed-out visitor — there is nothing personal to ask (q991);
 * - a rule whose locations have all left the organization is about nothing,
 *   and matches nobody without being asked.
 *
 * Rules are ANDed, cheapest-known first is the caller's order, and the first
 * "no" stops the evaluation. A resolver that throws is a "no" here: serving
 * fails toward showing less (P64), the opposite of a segment's send, which
 * must throw.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  AD_AUDIENCE_RULES,
  audienceRuleScope,
  type AdAudienceRule,
  type AdAudienceRuleKind,
} from '@jeiger/contracts';

/** Whom a rule is asked about. `userId` is `null` for a signed-out visitor. */
export interface AudienceViewer {
  readonly userId: string | null;
  /** The serve's salted viewer key (`ViewerKeysService`) — what retargeting remembers. */
  readonly viewerKey: string;
}

/** What a rule is about: the organization, and the locations of its that the rule names and are still active. */
export interface AudienceScope {
  readonly organizationId: string;
  readonly locationIds: readonly string[];
}

export interface AudienceRuleResolver {
  readonly kinds: readonly AdAudienceRuleKind[];
  /**
   * Whether this one viewer matches the rule at `now`. A personal rule is
   * only ever asked with a `userId`, and only with at least one location.
   */
  matches(
    rule: AdAudienceRule,
    viewer: AudienceViewer,
    scope: AudienceScope,
    now: Date,
  ): Promise<boolean>;
}

@Injectable()
export class AudienceRuleRegistry {
  private readonly logger = new Logger(AudienceRuleRegistry.name);
  private readonly resolvers = new Map<AdAudienceRuleKind, AudienceRuleResolver>();

  register(resolver: AudienceRuleResolver): void {
    for (const kind of resolver.kinds) {
      if (this.resolvers.has(kind)) {
        this.logger.warn(`audience rule "${kind}" registered twice; the later one answers`);
      }
      this.resolvers.set(kind, resolver);
    }
  }

  /** The kinds something in this process answers — a rule outside them cannot be saved. */
  answeredKinds(): ReadonlySet<AdAudienceRuleKind> {
    return new Set(this.resolvers.keys());
  }

  /**
   * Whether the viewer matches **every** rule. A rule nothing answers, a
   * personal rule about a visitor, a rule about no location and a resolver
   * that throws are each a "no".
   */
  async matches(
    rules: readonly AdAudienceRule[],
    viewer: AudienceViewer,
    organizationId: string,
    activeLocations: ReadonlySet<string>,
    now: Date,
  ): Promise<boolean> {
    for (const rule of rules) {
      // oxlint-disable-next-line no-await-in-loop -- ANDed: the first "no" ends it, so later rules are never asked.
      if (!(await this.matchesOne(rule, viewer, organizationId, activeLocations, now)))
        return false;
    }
    return rules.length > 0;
  }

  private async matchesOne(
    rule: AdAudienceRule,
    viewer: AudienceViewer,
    organizationId: string,
    activeLocations: ReadonlySet<string>,
    now: Date,
  ): Promise<boolean> {
    const resolver = this.resolvers.get(rule.kind);
    if (resolver === undefined) return false;
    const personal = AD_AUDIENCE_RULES[rule.kind].personal;
    if (personal && viewer.userId === null) return false;
    const locationIds = audienceRuleScope(rule, activeLocations);
    if (personal && locationIds.length === 0) return false;
    try {
      return await resolver.matches(rule, viewer, { organizationId, locationIds }, now);
    } catch (error) {
      this.logger.warn(
        `audience rule "${rule.kind}" could not be answered; not matching: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return false;
    }
  }
}
