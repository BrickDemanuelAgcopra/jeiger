/**
 * The capabilities an event needs beyond the one its route gates on (`EVT-1`,
 * PDD §6, ADR-051).
 *
 * `POST /events` carries `@Requires({ anyOf, select })`, which resolves
 * `event.create.<type>` from the body — the kind. The format and the price
 * cannot be a second decorator, because `@Requires` gates one key per request:
 * an online event needs `event.online`, a hybrid one `event.hybrid`, a paid one
 * `event.ticketing` — the keys feature map §29's matrix already sells.
 * `attributeFeatureKeysFor` says which; this asks `can()` about each as a peek
 * (booleans have nothing to consume) and refuses with the pipeline's own reason.
 *
 * **The venue (P44).** Binding a registered business as the venue is the
 * organizer's half of `venue.book` (`EVT-4`): the booking that follows is
 * created by the platform when the event is sent or confirmed, not by a request
 * a route could gate, so the capability is asked when the venue is *chosen*.
 * PDD §6 step 3 needs the venue's categories ("category venue-capable?"), and
 * they are the server's — looked up from the listing, never taken from a body.
 *
 * **The kind (P87b).** Applying an event template gates on
 * `event.create.template` — the capability to use blueprints — so the kind the
 * blueprint produces is asked here, for the same reason: one key per request,
 * and a template must not be a way round the gate on what it produces.
 *
 * The monthly quota is *not* here: `events.per_month` is the publish route's own
 * `@Requires`, so the guard consumes it and the interceptor releases it, with no
 * second copy of that bookkeeping.
 *
 * **It refuses in `RequiresGuard`'s shape** — `reason`, `upgradePath`,
 * `resetsAt` — so a client renders one upgrade prompt whichever door refused.
 * **No plan name, region or role is read here**: the same `EntitlementResolver`
 * the guard uses decides; this file only chooses which key to ask about.
 */

import { Injectable } from '@nestjs/common';
import {
  attributeFeatureKeysFor,
  featureKeyForEventType,
  type CreatableEventType,
  type Decision,
  type EventFormat,
  type FeatureKey,
} from '@jeiger/contracts';

import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { EventRejectedError } from '../event-errors.js';

@Injectable()
export class EventCapabilities {
  constructor(private readonly resolver: EntitlementResolver) {}

  /** Refuse unless every capability this format and pricing need is held. */
  async assertAttributes(
    context: EntitlementContext,
    attributes: { readonly format: EventFormat; readonly isPaid: boolean },
  ): Promise<void> {
    for (const featureKey of attributeFeatureKeysFor(attributes)) {
      // Sequential on purpose: the first refusal is the one reported.
      // oxlint-disable-next-line no-await-in-loop
      const decision = await this.resolver.can(context, featureKey, { consume: false });
      if (!decision.allowed) throw refusal(featureKey, decision);
    }
  }

  /**
   * Refuse unless the caller may create this **kind** of event (P87b).
   *
   * `POST /events` never needs this — its `@Requires({ anyOf, select })` reads
   * the kind out of the body and the guard asks. Applying a template does:
   * that route gates on `event.create.template`, which is "may I use
   * blueprints" and not "may I run a fundraiser", and a template that let
   * somebody past the gate on the kind it produces would be a way round a key
   * §29 sells. Asked as a peek — a boolean has nothing to consume.
   */
  async assertEventKind(context: EntitlementContext, type: CreatableEventType): Promise<void> {
    const featureKey = featureKeyForEventType(type);
    const decision = await this.resolver.can(context, featureKey, { consume: false });
    if (!decision.allowed) throw refusal(featureKey, decision);
  }

  /** Refuse unless the organizer may book this venue (`venue.book`, P44). */
  async assertVenueBooking(
    context: EntitlementContext,
    venueCategoryIds: readonly string[],
  ): Promise<void> {
    const featureKey = 'venue.book' satisfies FeatureKey;
    const decision = await this.resolver.can(
      { ...context, categoryIds: venueCategoryIds },
      featureKey,
      { consume: false },
    );
    if (!decision.allowed) throw refusal(featureKey, decision);
  }
}

function refusal(featureKey: FeatureKey, decision: Decision): EventRejectedError {
  const denied = decision.allowed ? undefined : decision;
  return new EventRejectedError('capability', 'You do not have access to this capability.', {
    featureKey,
    reason: denied?.reason,
    ...(denied?.upgradePath === undefined ? {} : { upgradePath: denied.upgradePath }),
    ...(denied?.resetsAt === undefined ? {} : { resetsAt: denied.resetsAt }),
  });
}
