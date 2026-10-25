/**
 * Sends the invitations a send has just minted (`CS-4`, `NOT-2`; PDD §8.4, §12).
 *
 * > "On submit, each participant receives email + SMS with event details
 * > (product pictures for Date Events)"
 *
 * Called by `NegotiationService.send` **after its transaction commits**, with
 * the plaintext tokens that transaction hashed into `event_participants`. It is
 * not an `event.sent` consumer, and cannot be: a domain event carries ids only,
 * and a token put on a Redis stream would be a credential in a log that is kept
 * for days. So the tokens live exactly as long as this call, and then only in
 * the rendered messages the notification engine enqueues — the same place a
 * verification link lives.
 *
 * **One trigger per participant**, keyed on the participant and the token's
 * hash, so a retried send (the route takes an `Idempotency-Key`, but a replay
 * after an error re-runs the handler) enqueues each message once per minted
 * token. **A failed enqueue is logged, not thrown**: the event is already
 * `Sent`, and a 500 for a committed move is a retry into an illegal transition.
 * The organizer still sees every participant as `Invited` on the table.
 *
 * **Under the RPS Challenge the invitation is `new.rps_challenge`** (P61, PRD
 * §12 q347): the same link, the same event details and product pictures (PRD
 * §7.1 step 4), with the challenger named and copy about who pays. One message,
 * not two — an invitee sent both would get two emails and two texts carrying
 * one single-use link.
 *
 * Addresses are opened from `CONTACT_VAULT` by the event module for this call
 * and are never logged here; a failure names the participant id only.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CostShareView } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
  type NegotiationSnapshot,
} from '../../event/negotiation/event-negotiation.port.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { formatMinor, InvitationContentService, tableLines } from './invitation-content.service.js';
import { buildInviteUrl } from './invitation-token.js';

export interface IssuedInvitation {
  readonly participantId: string;
  readonly token: string;
  readonly hash: string;
}

export const INVITATION_TEMPLATE = 'new.event_invitation';
/** P61: what an invitee receives instead when the scheme is the RPS Challenge. */
export const CHALLENGE_TEMPLATE = 'new.rps_challenge';

@Injectable()
export class InvitationDispatcher {
  private readonly logger = new Logger(InvitationDispatcher.name);

  constructor(
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    private readonly content: InvitationContentService,
    private readonly config: ConfigStore,
    private readonly notifications: NotificationsService,
  ) {}

  /** Answers how many participants had a message enqueued. */
  async dispatch(
    event: NegotiationSnapshot,
    view: CostShareView,
    issued: readonly IssuedInvitation[],
  ): Promise<number> {
    if (issued.length === 0) return 0;
    try {
      const [content, webBaseUrl, contacts] = await Promise.all([
        this.content.gather(event),
        this.config.get('notification.web_base_url', {}),
        this.events.invitationContacts(
          event.eventId,
          issued.map((invitation) => invitation.participantId),
        ),
      ]);
      const byId = new Map(contacts.map((contact) => [contact.participantId, contact]));
      const shared = {
        eventId: event.eventId,
        eventTitle: content.facts.title ?? 'an event',
        organizerName: content.organizerName,
        startsAt: content.facts.startsAt?.toISOString() ?? 'to be confirmed',
        venueName: content.venue?.name ?? '',
        estimateText:
          view.scheme === 'RPS_CHALLENGE'
            ? 'Who pays is decided by a game of Rock-Paper-Scissors.'
            : `Estimated cost: ${formatMinor(view.estimate.effectiveMinor, view.estimate.currency)}.`,
        rows: tableLines(view.rows, view.estimate.currency),
        products: content.products.map((product) => ({
          name: product.name,
          priceText:
            product.priceMinor === null || product.currency === null
              ? ''
              : formatMinor(product.priceMinor, product.currency),
          imageUrl: product.imageUrl ?? '',
        })),
        expiresAt: view.inviteExpiresAt ?? 'when the organizer closes it',
      };

      const challenge = view.scheme === 'RPS_CHALLENGE';
      const templateKey = challenge ? CHALLENGE_TEMPLATE : INVITATION_TEMPLATE;
      // TASK-172 · `EVT-15`: the invitation's banner in the event's style, or
      // none — always present, empty when unstyled, for the strict renderer.
      const extra = challenge
        ? { challengerName: content.organizerName }
        : {
            styleBackground: content.style?.background ?? '',
            styleForeground: content.style?.foreground ?? '',
          };

      let sent = 0;
      for (const invitation of issued) {
        const contact = byId.get(invitation.participantId);
        if (contact === undefined) continue;
        try {
          // Sequential: each enqueue is one Redis round trip, and a list is at
          // most `event.max_participants` long.
          // oxlint-disable-next-line no-await-in-loop
          await this.notifications.trigger({
            templateKey,
            recipients: [
              {
                ...(contact.userId === null ? {} : { userId: contact.userId }),
                ...(contact.email === null ? {} : { email: contact.email }),
                ...(contact.phone === null ? {} : { phone: contact.phone }),
                displayName: contact.name,
              },
            ],
            variables: {
              ...shared,
              ...extra,
              inviteUrl: buildInviteUrl(webBaseUrl, event.eventId, invitation.token),
            },
            idempotencyKey: `event:${event.eventId}:invitation:${invitation.participantId}:${invitation.hash.slice(0, 16)}`,
          });
          sent += 1;
        } catch (error) {
          this.logger.error(
            `could not enqueue the invitation for participant ${invitation.participantId}: ` +
              (error instanceof Error ? error.message : 'unknown error'),
          );
        }
      }
      return sent;
    } catch (error) {
      this.logger.error(
        `could not prepare the invitations for ${event.eventId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return 0;
    }
  }
}
