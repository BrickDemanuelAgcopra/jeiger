/**
 * Inbound SMS — a reply to a text JEIGER sent (P97b · `RST-2` "two-way
 * texting"; ADR-131 §3).
 *
 * The notification module owns the provider, so it owns the webhook and its
 * signature check (`TelnyxInboundController`); what a reply *means* belongs to
 * whoever sent the text it answers. So this is a registry, the
 * `BroadcastAudienceRegistry` shape: a module that texts people registers a
 * handler, and a verified inbound message is offered to each in turn until one
 * claims it. The first that answers `true` owns it; nobody claiming it is an
 * ordinary outcome (a stranger texting the number, a reply after the window),
 * logged and dropped.
 *
 * A handler must be **idempotent on `providerMessageId`**: a provider retries a
 * webhook it did not see answered, and the same message arrives twice.
 */

import { Injectable, Logger } from '@nestjs/common';

export interface InboundSms {
  /** E.164, as the provider reports the sender. */
  readonly from: string;
  readonly body: string;
  /** The provider's id for the message — what makes a redelivery land once. */
  readonly providerMessageId: string;
  readonly receivedAt: Date;
}

export interface InboundSmsHandler {
  readonly name: string;
  /** `true` when this handler kept the message. Never throws for "not mine". */
  handle(message: InboundSms): Promise<boolean>;
}

@Injectable()
export class InboundSmsRegistry {
  private readonly logger = new Logger(InboundSmsRegistry.name);
  private readonly handlers: InboundSmsHandler[] = [];

  register(handler: InboundSmsHandler): void {
    if (this.handlers.some((existing) => existing.name === handler.name)) {
      throw new Error(`inbound SMS handler ${handler.name} is already registered`);
    }
    this.handlers.push(handler);
  }

  /** Which handler kept it, or `null` when none did. A failing handler is raised. */
  async dispatch(message: InboundSms): Promise<string | null> {
    for (const handler of this.handlers) {
      // oxlint-disable-next-line no-await-in-loop -- first claimant wins, in registration order.
      if (await handler.handle(message)) return handler.name;
    }
    this.logger.log(`an inbound SMS (${message.providerMessageId}) matched no conversation`);
    return null;
  }
}
