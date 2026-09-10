/**
 * `trust.action` — the one event `modules/trust` publishes (`TS-2`).
 *
 * The P25 prompt puts it plainly: every enforcement action "emits `trust.action`
 * and writes immutable `admin_audit`". The two are not alternatives. The audit
 * row is the *record* — it commits with the case in one transaction and nothing
 * can change it afterwards — and this event is the *effect*, because seven of
 * the thirteen actions change state `modules/trust` may not write.
 *
 * ## Why one name for thirteen actions
 *
 * The `collection.updated` argument, which this repository has now made four
 * times: the consumers each care about one entry in `payload.action` and ignore
 * the rest, so thirteen names would be thirteen consumer groups doing what a
 * `switch` does. It also means a fourteenth action needs no new subscription —
 * only a module willing to carry it out.
 *
 * ## What it does not carry
 *
 * No evidence, no note, no reporter. A Redis stream every consumer group in the
 * platform can read is the last place a reporter's account of what happened
 * belongs, and no consumer needs it: one that wants the case reads it through
 * the console, as a person.
 *
 * It does carry `reason`, because that is what a suspension notification and an
 * `admin_audit` row on the *consumer's* side both need, and because an
 * enforcement action with no stated reason is refused before it gets here.
 *
 * ## A failed publish is logged and never thrown
 *
 * The trade every publisher in this repository makes, and the one place it is
 * uncomfortable: the case and its audit row are already committed, so the
 * moderator's answer is correct, but a lost `trust.action` is a suspension that
 * was decided and not carried out. That is why the *case* records
 * `delivered: false` for a delegated action and why `EnforcementService`
 * reports the publish outcome rather than assuming it — an action nobody
 * carried out has to be visible in the console rather than inferred from a log
 * line.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { CaseEntityType, EnforcementAction, RestrictionKind } from '@jeiger/contracts';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';

/** What one enforcement decision tells the rest of the platform. */
export interface TrustActionEvent {
  readonly caseId: string;
  readonly action: EnforcementAction;
  /** What the action landed on — usually, but not always, the case's own entity. */
  readonly targetType: CaseEntityType;
  readonly targetId: string;
  /** The moderator. Null for an action taken by an automated rule. */
  readonly actorId: string | null;
  readonly reason: string;
  /** Present for the three restriction actions; null means indefinite. */
  readonly restrictionKind?: RestrictionKind;
  readonly expiresAt?: string | null;
}

@Injectable()
export class TrustEvents {
  private readonly logger = new Logger(TrustEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  /**
   * @returns whether the event reached the stream. The caller records it on the
   * case as `delivered`, so "recorded but not carried out" is a fact in the
   * console rather than an inference from a log.
   */
  async action(event: TrustActionEvent): Promise<boolean> {
    try {
      await this.events.publish({
        name: 'trust.action',
        actor: event.actorId === null ? { type: 'system' } : { type: 'admin', id: event.actorId },
        // The *subject* is what was acted on, not the case: a consumer keys its
        // idempotency on the thing it is about to change.
        subject: { type: event.targetType, id: event.targetId },
        payload: {
          caseId: event.caseId,
          action: event.action,
          targetType: event.targetType,
          targetId: event.targetId,
          actorId: event.actorId,
          reason: event.reason,
          restrictionKind: event.restrictionKind ?? null,
          expiresAt: event.expiresAt ?? null,
        },
      });
      return true;
    } catch (error) {
      this.logger.error(
        `trust.action (${event.action} on ${event.targetType} ${event.targetId}) was decided and could not be published: ${messageOf(error)}`,
      );
      return false;
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
