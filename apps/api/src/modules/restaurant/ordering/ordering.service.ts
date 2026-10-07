/**
 * Ordering — a restaurant's delivery, takeout and catering links, the Order
 * tap that becomes a referral, and the commission on an order a provider
 * reports as having come from one (P98a · `RST-3`; feature map §22 row 5,
 * §39 "Transaction commissions … food ordering/delivery … attribution
 * (originating surface)"; ADR-132).
 *
 * ## The commission is attribution, and nothing else
 *
 * JEIGER takes no food order and moves no money for one. What it can know is
 * that a guest tapped Order **here** and a provider later reported an order
 * carrying that tap's referral id. That pairing — within
 * `ordering.attribution_window_hours` of the tap, for the provider the tap was
 * sent to — is the whole claim, and it is recorded as one `transactions` row:
 *
 * - `type: 'order'`, `amount` = the order's subtotal, `feeAmount` = JEIGER's
 *   share, resolved through `FEE_ENGINE` on `commission_ordering` for the
 *   restaurant's country (partner > plan > region > global, effective-dated);
 * - `surface` = where the tap came from, `region` = the restaurant's country,
 *   `payerId` = none (the provider pays its revenue share, and no account
 *   does), `payeeId` = the restaurant;
 * - `provider: 'internal'`, `status: 'pending'` — recorded, not collected:
 *   the provider's statement settles it (`succeeded`) or rejects it
 *   (`failed`) — `OrderingStatementsService`, TASK-106i (q882);
 * - `providerRef` = `ordering:<provider>:<order id>`, which the ledger is
 *   idempotent on — so a redelivered callback returns the same row, and the
 *   order row after it is `ON CONFLICT DO NOTHING`.
 *
 * An order with no referral, a referral for another provider, or one older
 * than the window is **acknowledged and recorded nowhere**: no JEIGER origin,
 * no commission. A cancellation of a recorded order cancels its `pending` row
 * (or reverses it in full once reconciliation has settled it); a partial
 * refund is not modelled (q888).
 *
 * ## Gates
 *
 * Linking and unlinking are the menu manager's (`permission.menu.manage`,
 * q886) with the `restaurant` switch asked here; no plan sells ordering. The
 * Order tap is public (a `beacon`: anybody may tap, signed in or not, and the
 * referral records the surface, never the person). The callback is the
 * adapter's signature and nothing else (`signed-callback`).
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  OrderReferralCreateSchema,
  OrderingCallbackEventSchema,
  OrderingLinkWriteSchema,
  ledgerSurfaceOfReferral,
  type FlagContext,
  type OrderReferral,
  type OrderingCallbackEvent,
  type OrderingLink,
  type OrderingLinkList,
  type OrderingMode,
  type PublicOrdering,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { LEDGER, type LedgerPort } from '../../commerce/ledger/ledger.port.js';
import {
  ORDERING_PARTNERS,
  type OrderingPartnersPort,
} from '../../monetization/affiliates/ordering-partners.port.js';
import {
  FEE_ENGINE,
  FeeCurrencyMismatchError,
  type FeeEnginePort,
} from '../../monetization/fees/fee.port.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import { MenuService } from '../menus/menu.service.js';
import { OrderingRegistry, type OrderingProvider } from './ordering.port.js';
import { OrderingStore, isUniqueViolation, type OrderingLinkRow } from './ordering.store.js';

export interface OrderingActor {
  readonly userId: string;
  readonly flags: FlagContext;
}

/** What one callback did, per event — for the log line and the tests, never the response. */
export type OrderingCallbackOutcome =
  'recorded' | 'duplicate' | 'unattributed' | 'cancelled' | 'ignored';

const HOUR_MS = 3_600_000;

@Injectable()
export class OrderingService {
  private readonly logger = new Logger(OrderingService.name);

  constructor(
    private readonly store: OrderingStore,
    private readonly registry: OrderingRegistry,
    private readonly capabilities: RestaurantCapabilities,
    private readonly menus: MenuService,
    private readonly config: ConfigStore,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    // TASK-106i · the integration partner a provider is (q882); absent in a
    // root without the affiliates module, which prices with no partner.
    @Optional()
    @Inject(ORDERING_PARTNERS)
    private readonly partners: OrderingPartnersPort | null = null,
  ) {}

  /*
   * ------------------------------------------------------------ dashboard
   */

  async links(businessId: string): Promise<OrderingLinkList> {
    const [rows, available, providers] = await Promise.all([
      this.store.links(businessId),
      this.registry.available(),
      this.registry.catalogue(),
    ]);
    const on = new Map(available.map((provider) => [provider.key, provider]));
    return {
      links: rows.map((row) =>
        linkView(
          row,
          on.get(row.provider) ?? this.registry.registered(row.provider),
          on.has(row.provider),
        ),
      ),
      providers,
    };
  }

  async link(actor: OrderingActor, businessId: string, body: unknown): Promise<OrderingLink> {
    const write = parse(OrderingLinkWriteSchema, body);
    await this.menus.assertOn(actor);
    const provider = await this.registry.get(write.provider);
    if (provider === undefined || !provider.modes.includes(write.mode)) {
      throw new RestaurantRejectedError(
        'provider_unavailable',
        'That ordering provider is not available for this kind of order.',
        { provider: write.provider, mode: write.mode },
      );
    }
    const problem = provider.validateRef(write.externalRef);
    if (problem !== null) {
      throw new RestaurantRejectedError('invalid', problem, { field: 'externalRef' });
    }
    try {
      const row = await this.store.insertLink({ businessId, ...write, actorId: actor.userId });
      return linkView(row, provider, true);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      throw new RestaurantRejectedError(
        'duplicate_link',
        'This restaurant already links that provider for that kind of order.',
        { provider: write.provider, mode: write.mode },
      );
    }
  }

  /** Unlinking is never gated: a restaurant can always stop sending guests somewhere. */
  async unlink(actor: OrderingActor, businessId: string, linkId: string): Promise<void> {
    if (!(await this.store.archiveLink(businessId, linkId, actor.userId))) {
      throw new RestaurantRejectedError('not_found', 'Not found.');
    }
  }

  /*
   * ---------------------------------------------------------------- guest
   */

  /**
   * What the listing's Order button offers: a published listing, the suite on,
   * each active link whose provider is still available. Empty otherwise — the
   * button renders nothing rather than a flow that ends in a refusal.
   */
  async publicOptions(businessId: string, flags: FlagContext): Promise<PublicOrdering> {
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined || !facts.published) return { options: [] };
    if (!(await this.capabilities.flagOn(flags))) return { options: [] };
    const [rows, available] = await Promise.all([
      this.store.links(businessId),
      this.registry.available(),
    ]);
    const on = new Map(available.map((provider) => [provider.key, provider]));
    return {
      options: rows
        .filter((row) => on.get(row.provider)?.modes.includes(row.mode) === true)
        .map((row) => ({ linkId: row.id, provider: row.provider, mode: row.mode })),
    };
  }

  /** An Order tap: record where it came from and send the guest to the provider. */
  async refer(businessId: string, body: unknown, flags: FlagContext): Promise<OrderReferral> {
    const request = parse(OrderReferralCreateSchema, body);
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined || !facts.published || !(await this.capabilities.flagOn(flags))) {
      throw new RestaurantRejectedError('not_found', 'Not found.');
    }
    const link = await this.store.findLink(businessId, request.linkId);
    const provider = link === null ? undefined : await this.registry.get(link.provider);
    if (link === null || provider === undefined || !provider.modes.includes(link.mode)) {
      throw new RestaurantRejectedError('link_inactive', 'That ordering link is not available.');
    }
    const referral = await this.store.insertReferral(link, request.surface);
    return {
      referralId: referral.id,
      url: provider.orderUrl({
        externalRef: link.externalRef,
        referralId: referral.id,
        mode: link.mode,
      }),
    };
  }

  /*
   * ---------------------------------------------------------------- phone
   */

  /**
   * P99b · Host mode: the ordering link a caller asked for on a call to the AI
   * receptionist, as a referral whose surface is `phone` — texted rather than
   * tapped, and earning exactly as a tap does (the provider must carry the
   * referral id back). The first link `publicOptions` offers for the mode, so
   * the phone offers nothing the listing's Order button would not. `null` when
   * there is none.
   */
  async phoneLink(
    businessId: string,
    mode: OrderingMode,
    flags: FlagContext,
  ): Promise<{ readonly url: string; readonly referralId: string } | null> {
    const offered = (await this.publicOptions(businessId, flags)).options.find(
      (option) => option.mode === mode,
    );
    if (offered === undefined) return null;
    const link = await this.store.findLink(businessId, offered.linkId);
    const provider = link === null ? undefined : await this.registry.get(link.provider);
    if (link === null || provider === undefined) return null;
    const referral = await this.store.insertReferral(link, 'phone');
    return {
      referralId: referral.id,
      url: provider.orderUrl({
        externalRef: link.externalRef,
        referralId: referral.id,
        mode: link.mode,
      }),
    };
  }

  /** Whether `phoneLink` would find a link for `mode` — asked without writing a referral. */
  async offersByPhone(
    businessId: string,
    mode: OrderingMode,
    flags: FlagContext,
  ): Promise<boolean> {
    return (await this.publicOptions(businessId, flags)).options.some(
      (option) => option.mode === mode,
    );
  }

  /*
   * ------------------------------------------------------------- callback
   */

  /**
   * One provider callback. Verified by the adapter (a registered one, whether
   * or not the platform still offers it — referrals already sent there still
   * earn), then each event handled on its own, so one bad event cannot stop
   * the rest being credited.
   */
  async callback(
    providerKey: string,
    rawBody: Buffer,
    headers: Readonly<Record<string, string | string[] | undefined>>,
    now = new Date(),
  ): Promise<OrderingCallbackOutcome[]> {
    const provider = this.registry.registered(providerKey);
    if (provider?.verifyCallback === undefined) {
      throw new RestaurantRejectedError('not_found', 'Not found.');
    }
    let events: readonly OrderingCallbackEvent[];
    try {
      events = await provider.verifyCallback(rawBody, headers);
    } catch (error) {
      this.logger.warn(
        error instanceof Error ? error.message : `refused a ${providerKey} callback`,
      );
      throw new RestaurantRejectedError('callback_refused', 'Signature verification failed.');
    }
    const outcomes: OrderingCallbackOutcome[] = [];
    // In order, one at a time: a provider may report an order and its
    // cancellation in one callback, and the second must find the first.
    /* oxlint-disable no-await-in-loop */
    for (const raw of events) {
      const event = OrderingCallbackEventSchema.safeParse(raw);
      if (!event.success) {
        outcomes.push('ignored');
        continue;
      }
      outcomes.push(
        event.data.status === 'completed'
          ? await this.completed(provider, event.data)
          : await this.cancelled(provider, event.data, now),
      );
    }
    /* oxlint-enable no-await-in-loop */
    return outcomes;
  }

  private async completed(
    provider: OrderingProvider,
    event: OrderingCallbackEvent,
  ): Promise<OrderingCallbackOutcome> {
    if (event.reference === null) return 'unattributed';
    const referral = await this.store.findReferral(event.reference);
    if (referral === null || referral.provider !== provider.key) return 'unattributed';
    const windowHours = await this.config.get('ordering.attribution_window_hours');
    const occurredAt = new Date(event.occurredAt);
    if (
      occurredAt.getTime() < referral.createdAt.getTime() ||
      occurredAt.getTime() > referral.createdAt.getTime() + windowHours * HOUR_MS
    ) {
      return 'unattributed';
    }
    if ((await this.store.findOrder(provider.key, event.providerOrderId)) !== null)
      return 'duplicate';

    const facts = await this.capabilities.facts(referral.businessId);
    const region = facts?.country ?? undefined;
    const partner = (await this.partners?.partnerFor(provider.key)) ?? null;
    const { commission, feeScheduleId } = await this.commission(
      region,
      partner?.partnerId,
      event.subtotalMinor,
      event.currency,
      occurredAt,
    );

    // Ledger first: it is idempotent on the reference, so a crash between the
    // two writes is repaired by the provider's own redelivery.
    const transaction = await this.ledger.record({
      type: 'order',
      payerId: null,
      payeeId: referral.businessId,
      amount: event.subtotalMinor,
      feeAmount: commission,
      taxAmount: 0,
      currency: event.currency,
      stream: 'commission_ordering',
      // A texted link (P99b's `phone`) is no `COMMERCE_SURFACES` value.
      surface: ledgerSurfaceOfReferral(referral.surface),
      region: region ?? null,
      provider: 'internal',
      providerRef: ledgerRef(provider.key, event.providerOrderId),
      status: 'pending',
      ...(feeScheduleId === null ? {} : { feeScheduleId }),
      metadata: {
        ordering_provider: provider.key,
        mode: referral.mode,
        referral_id: referral.id,
      },
    });
    const inserted = await this.store.insertOrder({
      businessId: referral.businessId,
      provider: provider.key,
      providerOrderId: event.providerOrderId,
      referralId: referral.id,
      mode: referral.mode,
      surface: referral.surface,
      subtotalMinor: event.subtotalMinor,
      currency: event.currency,
      commissionMinor: transaction.feeAmount,
      feeScheduleId: transaction.feeScheduleId ?? null,
      transactionId: transaction.id,
      completedAt: occurredAt,
    });
    return inserted ? 'recorded' : 'duplicate';
  }

  private async cancelled(
    provider: OrderingProvider,
    event: OrderingCallbackEvent,
    now: Date,
  ): Promise<OrderingCallbackOutcome> {
    const order = await this.store.findOrder(provider.key, event.providerOrderId);
    if (order === null || order.status === 'cancelled') return 'ignored';
    if (!(await this.store.cancelOrder(order.id, new Date(event.occurredAt)))) return 'ignored';
    // Nothing was collected on a `pending` claim, so a cancelled order cancels
    // it. One a later reconciliation already settled is reversed instead; one
    // its provider rejected (`failed`, TASK-106i) was never owed, so nothing
    // is reversed.
    const advanced = await this.ledger.advance(order.transactionId, 'cancelled');
    if (advanced?.status === 'succeeded' || advanced?.status === 'partially_refunded') {
      await this.ledger.recordReversal({
        parentTransactionId: order.transactionId,
        type: 'refund',
        amount: order.subtotalMinor,
        provider: 'internal',
        providerRef: `${ledgerRef(provider.key, event.providerOrderId)}:cancelled`,
        status: 'succeeded',
        surface: 'system',
        metadata: { ordering_provider: provider.key, cancelled_at: now.toISOString() },
      });
    }
    return 'cancelled';
  }

  /**
   * JEIGER's share, never more than the order. A schedule priced in another
   * currency charges nothing. The provider's integration partner, when it has
   * one, is `partner_id` (TASK-106i, q882): a partner-keyed row outranks the
   * region's.
   */
  private async commission(
    region: string | undefined,
    partnerId: string | undefined,
    subtotal: number,
    currency: string,
    at: Date,
  ): Promise<{ commission: number; feeScheduleId: string | null }> {
    try {
      const resolved = await this.fees.resolveFee(
        {
          stream: 'commission_ordering',
          ...(region === undefined ? {} : { region }),
          ...(partnerId === undefined ? {} : { partnerId }),
          at,
        },
        subtotal,
        currency,
      );
      return {
        commission: Math.min(resolved.feeAmount, subtotal),
        feeScheduleId: resolved.row?.id ?? null,
      };
    } catch (error) {
      if (!(error instanceof FeeCurrencyMismatchError)) throw error;
      this.logger.error(`ordering commission not priced in ${currency}: ${error.message}`);
      return { commission: 0, feeScheduleId: null };
    }
  }
}

const ledgerRef = (provider: string, orderId: string): string => `ordering:${provider}:${orderId}`;

function linkView(
  row: OrderingLinkRow,
  provider: OrderingProvider | undefined,
  available: boolean,
): OrderingLink {
  return {
    id: row.id,
    businessId: row.businessId,
    provider: row.provider,
    mode: row.mode,
    externalRef: row.externalRef,
    available: available && provider?.modes.includes(row.mode) === true,
    reportsOrders: provider?.verifyCallback !== undefined,
    createdAt: row.createdAt.toISOString(),
  };
}
