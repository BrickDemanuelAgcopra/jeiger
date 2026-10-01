/**
 * The attendance rules of a saved segment — `attended` and `rsvp_status`
 * (P100e · `NET-1`; ADR-140 §2).
 *
 * Both are about `rsvps` and `event_waitlist_entries`, this module's tables,
 * which carry the event's group themselves — so the scope (the group, or the
 * network's groups) is a column filter and no event row is read:
 *
 * - `attended` — **checked in** (`rsvps.attendance`, the current mark) at an
 *   event of a scope group at or after `now − withinDays`. A no-show, or a
 *   Going nobody scanned, did not attend (P86a: nothing is a no-show until
 *   somebody says so, and nothing is attendance either).
 * - `rsvp_status` — this event's `going`, `maybe` or `not_going` answer, or a
 *   place in its live queue (`waitlist`). The event must be the subject's when
 *   the segment is saved (`validate`, through `EVENT_RSVPS`: its group is one
 *   of the scope's); a network event counts for the network through its home
 *   group (q934).
 */

import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { RsvpStatus, SegmentRule, SegmentRuleProblem } from '@jeiger/contracts';

import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import {
  SegmentRuleRegistry,
  type SegmentRuleResolver,
  type SegmentScope,
} from '../../notification/broadcasts/segments/segment-rule.registry.js';
import { RsvpStore } from '../rsvp.store.js';

const DAY_MS = 86_400_000;

@Injectable()
export class RsvpSegmentRules implements SegmentRuleResolver, OnModuleInit {
  readonly kinds = ['attended', 'rsvp_status'] as const;

  constructor(
    private readonly registry: SegmentRuleRegistry,
    private readonly store: RsvpStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async validate(scope: SegmentScope, rule: SegmentRule): Promise<readonly SegmentRuleProblem[]> {
    if (rule.kind !== 'rsvp_status') return [];
    const facts = await this.events.factsFor(rule.eventId);
    if (facts?.groupId !== undefined && facts.groupId !== null) {
      if (scope.groupIds.includes(facts.groupId)) return [];
    }
    return [
      {
        field: 'eventId',
        code: 'not_subjects_event',
        message:
          scope.subjectType === 'network'
            ? 'Pick an event of one of this network’s groups.'
            : 'Pick an event of this group.',
      },
    ];
  }

  async filter(
    scope: SegmentScope,
    rule: SegmentRule,
    userIds: readonly string[],
    now: Date,
  ): Promise<ReadonlySet<string>> {
    switch (rule.kind) {
      case 'attended': {
        const since = new Date(now.getTime() - rule.withinDays * DAY_MS);
        return new Set(await this.store.checkedInAmong(scope.groupIds, since, userIds));
      }
      case 'rsvp_status': {
        const answers = rule.statuses.filter(
          (status): status is Extract<RsvpStatus, 'going' | 'maybe' | 'not_going'> =>
            status !== 'waitlist',
        );
        const [answered, queued] = await Promise.all([
          this.store.answeredAmong(rule.eventId, scope.groupIds, answers, userIds),
          rule.statuses.includes('waitlist')
            ? this.store.queuedAmong(rule.eventId, scope.groupIds, userIds)
            : Promise.resolve([]),
        ]);
        return new Set([...answered, ...queued]);
      }
      default: {
        throw new Error(`The rsvp module does not answer "${rule.kind}".`);
      }
    }
  }
}
