/**
 * Everything a settlement says to anybody, after the decision has committed
 * (P77 · `CS-8`, `PAY-3`, `NOT-2`; ADR-085).
 *
 * The `GiftAnnouncer` arrangement: two outlets — the notification engine and
 * the domain-event bus — both **best-effort and after commit**, each trigger
 * carrying an idempotency key derived from what it announces, so a retried
 * call enqueues once. A failure is logged and swallowed: the money has moved
 * (or not) whatever a queue does.
 *
 * ## Where the pay link goes
 *
 * An account payer is a `{ userId }` recipient, reached by push and inbox only
 * (q247), which link the signed-in `/settlements/:chargeId`; the token is not
 * put in their job at all. A payer invited by address or number is reached
 * there, with the link built from the token the caller just minted
 * (`buildPayUrl`). The token is used once, here, and never logged: the log
 * line names the charge.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  COST_SHARE_SETTLEMENT,
  type CostShareSettlementPort,
} from '../../costshare/settlement/cost-share-settlement.port.js';
import type { NotificationRecipient } from '../../notification/notification.types.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { minorUnits } from '../entities/transaction.entity.js';
import { buildPayUrl } from './settlement-pay-token.js';
import type { SettlementChargeRow, SettlementRow } from './settlement.entity.js';

/** What `settlement.updated`'s `change` may say (see `DOMAIN_EVENT_NAMES`). */
export type SettlementChange =
  | 'opened'
  | 'collecting'
  | 'charge_paid'
  | 'charge_action_required'
  | 'charge_unpaid'
  | 'collected'
  | 'held'
  | 'released'
  | 'paid_out'
  | 'refunded'
  | 'cancelled';

/**
 * Minor units as display text — `1250 EUR` → `€12.50` — built with integer
 * arithmetic and handed to `Intl` as a string, so no amount passes through a
 * float (the rule `formatMinor` in the invitation copy follows).
 */
export function formatSettlementMoney(minor: number, currency: string): string {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  const whole = BigInt(Math.abs(Math.trunc(minor)));
  const scale = 10n ** BigInt(digits);
  const decimal =
    digits === 0
      ? `${whole}`
      : `${whole / scale}.${(whole % scale).toString().padStart(digits, '0')}`;
  return format.format(`${minor < 0 ? '-' : ''}${decimal}` as Intl.StringNumericLiteral);
}

@Injectable()
export class SettlementAnnouncer {
  private readonly logger = new Logger(SettlementAnnouncer.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly events: EventBusPublisher,
    private readonly config: ConfigStore,
    @Inject(COST_SHARE_SETTLEMENT) private readonly costShare: CostShareSettlementPort,
  ) {}

  /**
   * The payer is asked to pay: the first ask, after a decline, or a reminder.
   *
   * @param token The token minted for this ask, or `null` for an account payer.
   */
  async paymentDue(input: {
    readonly settlement: SettlementRow;
    readonly charge: SettlementChargeRow;
    readonly eventTitle: string | null;
    readonly token: string | null;
    readonly declined: boolean;
    readonly now: Date;
  }): Promise<void> {
    const { settlement, charge } = input;
    await this.safely(`payment due for charge ${charge.id}`, async () => {
      const recipient = await this.recipientOf(settlement, charge);
      if (recipient === null) return;
      const hoursLeft =
        charge.payBy === null
          ? 0
          : Math.max(1, Math.ceil((charge.payBy.getTime() - input.now.getTime()) / 3_600_000));
      const payUrl =
        recipient.userId === undefined && input.token !== null
          ? buildPayUrl(await this.config.get('notification.web_base_url'), charge.id, input.token)
          : '';
      await this.notifications.trigger({
        templateKey: 'account.settlement_payment_due',
        recipients: [recipient],
        variables: {
          chargeId: charge.id,
          eventTitle: input.eventTitle ?? 'your event',
          amount: formatSettlementMoney(minorUnits(charge.amount) ?? 0, settlement.currency),
          hoursLeft,
          payUrl,
          declined: input.declined ? 'yes' : '',
        },
        // One notice per ask: the token hash differs every time one is minted.
        idempotencyKey: `settlement-due:${charge.id}:${charge.attempts}:${charge.remindersSent}:${input.declined ? 'd' : 'a'}`,
      });
    });
    await this.changed(settlement, 'charge_action_required', charge.id);
  }

  /** A receipt: the share was taken. */
  async charged(input: {
    readonly settlement: SettlementRow;
    readonly charge: SettlementChargeRow;
    readonly eventTitle: string | null;
  }): Promise<void> {
    const { settlement, charge } = input;
    await this.safely(`receipt for charge ${charge.id}`, async () => {
      const recipient = await this.recipientOf(settlement, charge);
      if (recipient === null || recipient.phone !== undefined) return; // a receipt has no SMS row
      await this.notifications.trigger({
        templateKey: 'account.settlement_charged',
        recipients: [recipient],
        variables: {
          chargeId: charge.id,
          eventTitle: input.eventTitle ?? 'your event',
          amount: formatSettlementMoney(minorUnits(charge.amount) ?? 0, settlement.currency),
          decidedByRps: settlement.decidedByRps ? 'yes' : '',
        },
        idempotencyKey: `settlement-charged:${charge.id}`,
      });
    });
    await this.changed(settlement, 'charge_paid', charge.id);
  }

  /** A share of a cancelled event came back. */
  async refunded(input: {
    readonly settlement: SettlementRow;
    readonly charge: SettlementChargeRow;
    readonly eventTitle: string | null;
    readonly amount: number;
    readonly retained: boolean;
  }): Promise<void> {
    const { settlement, charge } = input;
    await this.safely(`refund notice for charge ${charge.id}`, async () => {
      const recipient = await this.recipientOf(settlement, charge);
      if (recipient === null || recipient.phone !== undefined) return;
      await this.notifications.trigger({
        templateKey: 'account.settlement_refunded',
        recipients: [recipient],
        variables: {
          chargeId: charge.id,
          eventTitle: input.eventTitle ?? 'your event',
          amount: formatSettlementMoney(input.amount, settlement.currency),
          retained: input.retained ? 'yes' : '',
        },
        idempotencyKey: `settlement-refunded:${charge.id}`,
      });
    });
  }

  /** `settlement.updated` — ids only. */
  async changed(
    settlement: SettlementRow,
    change: SettlementChange,
    chargeId?: string,
  ): Promise<void> {
    await this.safely(`settlement.updated(${change}) for ${settlement.id}`, () =>
      this.events.publish({
        name: 'settlement.updated',
        actor: { type: 'system' },
        subject: { type: 'settlement', id: settlement.id },
        payload: {
          settlementId: settlement.id,
          eventId: settlement.eventId,
          change,
          ...(chargeId === undefined ? {} : { chargeId }),
        },
      }),
    );
  }

  /**
   * An account payer by id; anybody else by the contact the organizer typed
   * for them, opened for this one send. Email first, the number otherwise.
   */
  private async recipientOf(
    settlement: SettlementRow,
    charge: SettlementChargeRow,
  ): Promise<NotificationRecipient | null> {
    if (charge.payerUserId !== null) return { userId: charge.payerUserId };
    if (charge.participantId === null) return null; // an erased organizer
    const [contact] = await this.costShare.contactsFor(settlement.eventId, [charge.participantId]);
    if (contact?.email != null) return { email: contact.email };
    if (contact?.phone != null) return { phone: contact.phone };
    return null;
  }

  private async safely(what: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(
        `could not announce ${what}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}
