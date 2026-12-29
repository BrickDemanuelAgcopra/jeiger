/**
 * `modules/commerce` — Stripe, the subscription lifecycle, Connect, the ledger
 * and the finance console (PDD §4 `commerce`, §13; `PAY-1`, `PLAN-3`).
 *
 * **Opened by P26 with everything `PAY-1` (web), `PLAN-3` and `MON-1` name as
 * P0.** PDD §4 files six things under this module — "Stripe/app billing,
 * wallet/ledger, consumables, gifts, settlements, payouts, refunds, fee engine"
 * — and four of them belong to later prompts: the consumables wallet is P68,
 * gifts are P76, settlements are P77, app-store billing is P78 (`store/`). The fee engine
 * is `modules/monetization`, because `MON-1`'s table is read by eight modules
 * and not one of them should have to import this one.
 *
 * `@Global()`, and for one reason that matters and one that follows from it:
 * **`LEDGER`**. PDD §13 says "every money movement is a `transactions` row",
 * and seven later prompts move money. A port they can inject without importing
 * this module is the `RESTRICTIONS` argument exactly.
 *
 * ## Four things are exported and no more
 *
 * | Export | Asked by | Answers |
 * | --- | --- | --- |
 * | `LEDGER` | gifts (P76), settlements (P77), tickets (P86), boosts (P87), virtual goods (P102) | record this money movement, with its fee resolved and its invariants held |
 * | `STRIPE_GATEWAY` | mobile billing (P78) for receipt validation, settlements (P77) for transfers | talk to Stripe through a narrow port |
 * | `WALLET` | dating (P68) for SuperSwipes, Spotlights and Notes | spend a consumable credit, or hand one back |
 * | `AD_BILLING` | ads (P79) | charge an advertiser's billing member for a day of spend, sell a promotion, refund one |
 * | `API_BILLING` | public API (P91b) | charge an API billing member for a closed month, take a failed invoice by hand, read a charge's status |
 * | `PARTNER_BILLING` | partners (P106b) | charge a Certified Partner Program member's billing member for a monthly statement, take a failed one by hand, read a charge's status |
 * | `DATA_LICENCE_BILLING` | data licensing (TASK-106j) | charge a licence's payer for an invoice, take a failed one by hand, read a charge's status |
 * | `SDK_BILLING` | SDK licensing (TASK-107d) | charge an SDK licence's payer for an invoice or a rev-share statement, take a failed one by hand, read a charge's status |
 * | `DUES_BILLING` | rsvp (P103a) | renew a member's dues off-session on their saved card, take a period by hand, refund one |
 * | `DONATION_BILLING` | rsvp (P103b) | take a gift to a fundraising campaign on-session, refund one |
 * | `VENUE_BOOKING_BILLING` | restaurant (TASK-241d) | take an organizer's court prepayment on-session, refund one |
 * | `TOURNAMENT_ENTRY_BILLING` | tournament (TASK-244c, 244h) | take a player's share of a paid entry on-session, refund one; charge an organizer's offline-fee bill off-session |
 * | `TICKET_BILLING` | rsvp (q1033) | refund a ticket order — Stripe first, then the reversal |
 * | `CARD_HOLDS` | restaurant (P81) | is this one of the guest's own saved cards, for a reservation's card hold |
 * | `GIFT_FACTS` | affiliates (P106c) | what a gift's purchase was worth, to whom, and whether it still stands |
 * | `BRAND_REVENUE` | brands (TASK-107b) | one brand's own money, by stream |
 * | `BRAND_REV_SHARE` | brands (TASK-107i) | what a brand's operator has earned and been paid; retry a failed payout |
 *
 * No store is exported and no service is. A module that wants to charge
 * somebody records a ledger row and calls the gateway; a module that wants to
 * *change a subscription* does it through this module's own HTTP routes,
 * because that is where the enforcement, the coupon and the projection live.
 *
 * ## What it injects, and from where
 *
 * - `FEE_ENGINE` (`monetization`) — every charge resolves its fee through it.
 * - `BRAND_OPERATORS` (`monetization/brands`, TASK-107i, `@Optional()`) — who
 *   a white-label brand's rev-share is paid to.
 * - `RESTRICTIONS` (`trust`) — `TS-2`'s frozen payments, checked before a card
 *   is saved and before a charge. It fails closed by construction.
 * - `SUBSCRIPTION_WRITER` and `PLAN_PRICING` (`entitlement`) — the two halves of
 *   `user_subscriptions` and `plans` this module may not touch directly. Both
 *   are new in P26 and both are ports for the same reason: the tables belong to
 *   that module and the Stripe lifecycle belongs to this one.
 * - `NotificationsService`, `ConfigStore`, `AuditService`, `StorageService`,
 *   `QueueService`, `DataRightsRegistry` — all `@Global()`, all injected.
 *
 * Every one of those is a `@Global()` provider, so this module imports nothing
 * but `TypeOrmModule.forFeature`. That is the module rule working: eleven
 * tables and six collaborators, and no import of another domain module.
 *
 * ## `forRoot({ processors })` is the `api-core` / `api-worker` split
 *
 * `api-core` *triggers* background work — a failed invoice enqueues a dunning
 * retry, a paid one enqueues a PDF archive — and `api-worker` drains it.
 * `BullModule.registerQueue` is what makes a `@Processor()` an actual BullMQ
 * worker; without it a job waits for ever and nothing says so. The same split
 * `NotificationModule` and `IdentityModule` make, for the same reason.
 *
 * **The webhook controller is registered in both roots and only serves in one.**
 * `api-worker` binds no port, so its controllers are instantiated and answer
 * nothing. Leaving it in keeps the two module graphs identical, which
 * `test/composition-roots.test.ts` checks.
 */

import { Global, Module, type DynamicModule } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdBillingService } from './ad-billing/ad-billing.service.js';
import { AD_BILLING } from './ad-billing/ad-billing.port.js';
import { API_BILLING } from './api-billing/api-billing.port.js';
import { ApiBillingService } from './api-billing/api-billing.service.js';
import { ApiPaymentAnnouncer } from './api-billing/api-payment.announcer.js';
import { PARTNER_BILLING } from './partner-billing/partner-billing.port.js';
import { PartnerBillingService } from './partner-billing/partner-billing.service.js';
import { PartnerPaymentAnnouncer } from './partner-billing/partner-payment.announcer.js';
import { DATA_LICENCE_BILLING } from './data-licence-billing/data-licence-billing.port.js';
import { DataLicenceBillingService } from './data-licence-billing/data-licence-billing.service.js';
import { DataLicencePaymentAnnouncer } from './data-licence-billing/data-licence-payment.announcer.js';
import { SDK_BILLING } from './sdk-billing/sdk-billing.port.js';
import { SdkBillingService } from './sdk-billing/sdk-billing.service.js';
import { SdkPaymentAnnouncer } from './sdk-billing/sdk-payment.announcer.js';
import { CARD_HOLDS } from './card-holds/card-holds.port.js';
import { CardHoldsService } from './card-holds/card-holds.service.js';
import { AdPaymentAnnouncer } from './ad-billing/ad-payment.announcer.js';
import { BillingService } from './billing/billing.service.js';
import { BillingStore } from './billing/billing.store.js';
import { MeBillingController } from './billing/me-billing.controller.js';
import { CommerceDataRightsContributor } from './commerce-data-rights.contributor.js';
import { BusinessPayoutsController, MePayoutsController } from './connect/connect.controller.js';
import { ConnectService } from './connect/connect.service.js';
import { PAYOUT_ACCOUNTS } from './connect/payout-accounts.port.js';
import { PayoutAccountsProvider } from './connect/payout-accounts.provider.js';
import { TicketPaymentAnnouncer } from './tickets/ticket-payment.announcer.js';
import { DONATION_BILLING } from './donations/donation-billing.port.js';
import { DonationBillingService } from './donations/donation-billing.service.js';
import { DonationPaymentAnnouncer } from './donations/donation-payment.announcer.js';
import { RESERVATION_FEE_BILLING } from './reservation-fees/reservation-fee-billing.port.js';
import { AdminRecoveriesController } from './recoveries/admin-recoveries.controller.js';
import { BusinessEarningsController } from './recoveries/business-earnings.controller.js';
import { PayeeRecoveryService } from './recoveries/payee-recovery.service.js';
import { PAYEE_RECOVERIES } from './recoveries/payee-recoveries.port.js';
import { VoucherBillingService } from './vouchers/voucher-billing.service.js';
import { VoucherDataRightsContributor } from './vouchers/voucher-data-rights.contributor.js';
import { VoucherOfferService } from './vouchers/voucher-offer.service.js';
import { VoucherOfferStore } from './vouchers/voucher-offer.store.js';
import { VoucherService } from './vouchers/voucher.service.js';
import { VoucherStore } from './vouchers/voucher.store.js';
import {
  AdminVouchersController,
  BusinessVouchersController,
  VouchersController,
} from './vouchers/vouchers.controller.js';
import {
  AdminVoucherOffersController,
  BusinessVoucherOffersController,
} from './vouchers/voucher-offers.controller.js';
import { ReservationFeeBillingService } from './reservation-fees/reservation-fee-billing.service.js';
import { VENUE_BOOKING_BILLING } from './venue-billing/venue-booking-billing.port.js';
import { VenueBookingBillingService } from './venue-billing/venue-booking-billing.service.js';
import { VenueBookingPaymentAnnouncer } from './venue-billing/venue-booking-payment.announcer.js';
import { TOURNAMENT_ENTRY_BILLING } from './tournament-billing/tournament-entry-billing.port.js';
import { TournamentEntryBillingService } from './tournament-billing/tournament-entry-billing.service.js';
import { TournamentEntryPaymentAnnouncer } from './tournament-billing/tournament-entry-payment.announcer.js';
import { DUES_BILLING } from './dues/dues-billing.port.js';
import { TICKET_BILLING } from './tickets/ticket-billing.port.js';
import { TicketBillingService } from './tickets/ticket-billing.service.js';
import { DuesBillingService } from './dues/dues-billing.service.js';
import { DuesPaymentAnnouncer } from './dues/dues-payment.announcer.js';
import { ConnectStore } from './connect/connect.store.js';
import { AdminCouponsController } from './coupons/admin-coupons.controller.js';
import { CouponService } from './coupons/coupon.service.js';
import { CouponStore } from './coupons/coupon.store.js';
import {
  BillingProfileRow,
  BillingSubscriptionRow,
  PaymentMethodRow,
  StoreAccountRow,
} from './entities/billing.entity.js';
import {
  CouponRedemptionRow,
  CouponRow,
  DisputeRow,
  InvoiceRow,
  PayoutAccountRow,
  PayoutRow,
  WebhookEventRow,
} from './entities/commerce-ops.entity.js';
import { TransactionRow } from './entities/transaction.entity.js';
import { AdminFinanceController } from './finance/admin-finance.controller.js';
import { AdminPriceTestsController } from './finance/admin-price-tests.controller.js';
import { AdminLedgerController } from './finance/admin-ledger.controller.js';
import { BRAND_REVENUE } from './finance/brand-revenue.port.js';
import { BrandRevenueProvider } from './finance/brand-revenue.provider.js';
import {
  BrandRevShareProcessor,
  BrandRevShareScheduler,
} from './brand-rev-share/brand-rev-share.jobs.js';
import { BRAND_REV_SHARE } from './brand-rev-share/brand-rev-share.port.js';
import { BrandRevShareService } from './brand-rev-share/brand-rev-share.service.js';
import { BrandRevShareStore } from './brand-rev-share/brand-rev-share.store.js';
import { FinanceReadModelService } from './finance/finance-read-model.service.js';
import { InvoicePdfProcessor } from './invoices/invoice-pdf.processor.js';
import { InvoiceStore } from './invoices/invoice.store.js';
import { LEDGER } from './ledger/ledger.port.js';
import { LedgerService } from './ledger/ledger.service.js';
import { LedgerStore } from './ledger/ledger.store.js';
import { RefundService } from './refunds/refund.service.js';
import { StripeClient } from './stripe/stripe.client.js';
import { STRIPE_GATEWAY } from './stripe/stripe.gateway.js';
import { DunningProcessor } from './subscriptions/dunning.processor.js';
import { OrganizerSeatSweepScheduler } from './subscriptions/organizer-seats.jobs.js';
import { OrganizerSeatsListener } from './subscriptions/organizer-seats.listener.js';
import { OrganizerSeatsService } from './subscriptions/organizer-seats.service.js';
import { DunningService } from './subscriptions/dunning.service.js';
import { BusinessPlanSubscriptionsController } from './subscriptions/business-plan-subscriptions.controller.js';
import { MeSubscriptionsController } from './subscriptions/me-subscriptions.controller.js';
import { LifetimePurchaseService } from './subscriptions/lifetime-purchase.service.js';
import { SubscriptionAttributionService } from './subscriptions/subscription-attribution.service.js';
import { FinanceAnalyticsService } from './finance/finance-analytics.service.js';
import { SubscriptionService } from './subscriptions/subscription.service.js';
import { SubscriptionStore } from './subscriptions/subscription.store.js';
import { AccountWebhookHandler } from './webhooks/handlers/account.handler.js';
import { DisputeWebhookHandler } from './webhooks/handlers/dispute.handler.js';
import { InvoiceWebhookHandler } from './webhooks/handlers/invoice.handler.js';
import { PaymentIntentWebhookHandler } from './webhooks/handlers/payment-intent.handler.js';
import { SubscriptionWebhookHandler } from './webhooks/handlers/subscription.handler.js';
import { StripeWebhookController } from './webhooks/stripe-webhook.controller.js';
import { CommerceMetrics } from './webhooks/commerce-metrics.js';
import { WebhookDispatcherService } from './webhooks/webhook-dispatcher.service.js';
import { WebhookLogStore } from './webhooks/webhook-log.store.js';
import { GiftAnnouncer } from './gifts/gift-announcer.js';
import { GiftCheckoutService } from './gifts/gift-checkout.service.js';
import { GiftPayabilityService } from './gifts/gift-payability.service.js';
import { GiftSuggestionsService } from './gifts/gift-suggestions.service.js';
import { GiftDataRightsContributor } from './gifts/gift-data-rights.contributor.js';
import { GIFT_ENTITIES } from './gifts/gift.entity.js';
import { GiftSweepProcessor, GiftSweepScheduler } from './gifts/gift.jobs.js';
import { GiftService } from './gifts/gift.service.js';
import { GiftStore } from './gifts/gift.store.js';
import { GIFT_FACTS } from './gifts/gift-facts.port.js';
import { GiftFactsProvider } from './gifts/gift-facts.provider.js';
import { GiftViewsService } from './gifts/gift-views.service.js';
import {
  AdminGiftsController,
  BusinessGiftsController,
  GiftsController,
  MeGiftsController,
} from './gifts/gifts.controller.js';
import { SettlementAnnouncer } from './settlements/settlement-announcer.js';
import { SettlementDataRightsContributor } from './settlements/settlement-data-rights.contributor.js';
import { SETTLEMENT_ENTITIES } from './settlements/settlement.entity.js';
import { SettlementProcessor, SettlementSweepScheduler } from './settlements/settlement.jobs.js';
import { SettlementEventListener } from './settlements/settlement.listener.js';
import { SettlementPayService } from './settlements/settlement-pay.service.js';
import { SettlementPayoutService } from './settlements/settlement-payout.service.js';
import { SettlementScheduler } from './settlements/settlement-scheduler.js';
import { SettlementService } from './settlements/settlement.service.js';
import { SettlementStore } from './settlements/settlement.store.js';
import { SettlementViewsService } from './settlements/settlement-views.service.js';
import {
  AdminSettlementsController,
  BusinessSettlementsController,
  EventSettlementController,
  MeSettlementsController,
  PayLinkController,
} from './settlements/settlements.controller.js';
import { STORE_CONTROLLERS, STORE_PROVIDERS } from './store/store.providers.js';
import { AdminConsumablesController } from './wallet/admin-consumables.controller.js';
import { AdminCoinPacksController } from './coins/admin-coin-packs.controller.js';
import { CoinPackCatalogService } from './coins/coin-pack-catalog.service.js';
import { CoinPurchaseService } from './coins/coin-purchase.service.js';
import { MeCoinsController } from './coins/me-coins.controller.js';
import { ConsumableCatalogService } from './wallet/consumable-catalog.service.js';
import { ConsumablePurchaseService } from './wallet/consumable-purchase.service.js';
import { MeWalletController } from './wallet/me-wallet.controller.js';
import { WALLET_ENTITIES } from './wallet/wallet.entity.js';
import { WalletSweepProcessor, WalletSweepScheduler } from './wallet/wallet.jobs.js';
import { WALLET } from './wallet/wallet.port.js';
import { WalletService } from './wallet/wallet.service.js';
import { WalletStore } from './wallet/wallet.store.js';
import { CommerceAnalyticsSource } from './analytics/commerce-analytics.source.js';

/** The queues this module drains. Must match the `@Processor()` names below. */
export const COMMERCE_QUEUE_NAMES = [
  'billing',
  'invoice',
  'wallet',
  'gift',
  'settlement',
  // TASK-107i · brand operators' rev-share: accrue, reverse, decide, pay.
  'brand-rev-share',
] as const;

/** P68 adds the wallet sweep and the scheduler that registers it — both worker-only. */
const PROCESSORS = [
  DunningProcessor,
  // TASK-092f · registers the daily per-group recount on the `billing` queue.
  OrganizerSeatSweepScheduler,
  InvoicePdfProcessor,
  WalletSweepProcessor,
  WalletSweepScheduler,
  // P76 · the gift breakage sweep.
  GiftSweepProcessor,
  GiftSweepScheduler,
  // P77 · settlement charge times, payouts and the sweep.
  SettlementProcessor,
  SettlementSweepScheduler,
  // TASK-107i · the hourly brand rev-share run.
  BrandRevShareProcessor,
  BrandRevShareScheduler,
];

const ENTITIES = [
  TransactionRow,
  BillingProfileRow,
  PaymentMethodRow,
  BillingSubscriptionRow,
  StoreAccountRow,
  InvoiceRow,
  CouponRow,
  CouponRedemptionRow,
  PayoutAccountRow,
  PayoutRow,
  DisputeRow,
  WebhookEventRow,
  ...WALLET_ENTITIES,
  ...GIFT_ENTITIES,
  ...SETTLEMENT_ENTITIES,
];

export interface CommerceModuleOptions {
  /**
   * Whether this process drains the `billing`, `invoice` and `wallet` queues.
   *
   * `false` in `api-core`, which enqueues and returns; `true` in `api-worker`.
   * A dunning retry is deliberately delayed by hours, so this queue's normal
   * state is "full of jobs that are not due yet" — and a process that registered
   * the workers without being the one meant to drain them would run a payment
   * retry on a web replica in the middle of serving requests.
   */
  readonly processors: boolean;
}

@Global()
@Module({})
export class CommerceModule {
  static forRoot(options: CommerceModuleOptions): DynamicModule {
    return {
      module: CommerceModule,
      imports: [
        TypeOrmModule.forFeature(ENTITIES),
        // This is what registers BullMQ's explorer, and the explorer is what
        // turns a `@Processor()` provider into a running worker.
        ...(options.processors
          ? [BullModule.registerQueue(...COMMERCE_QUEUE_NAMES.map((name) => ({ name })))]
          : []),
      ],
      controllers: [
        // TASK-338 · `PAY-4`: merchant voucher offers, and the platform's review of them.
        AdminRecoveriesController,
        BusinessEarningsController,
        BusinessVoucherOffersController,
        AdminVoucherOffersController,
        VouchersController,
        BusinessVouchersController,
        AdminVouchersController,
        MeBillingController,
        MeSubscriptionsController,
        BusinessPlanSubscriptionsController,
        MePayoutsController,
        BusinessPayoutsController,
        StripeWebhookController,
        AdminFinanceController,
        // TASK-092c · what each variant of a price test sold.
        AdminPriceTestsController,
        // P77 · Money ▸ Refunds, ▸ Payouts, ▸ Disputes: two narrow ledger reads.
        AdminLedgerController,
        AdminCouponsController,
        MeWalletController,
        AdminConsumablesController,
        // P102b · `RPS-8`: coin packs, bought with money and credited through `COIN_WALLET`.
        MeCoinsController,
        AdminCoinPacksController,
        // P76 · `HOME-5`, `COL-2`.
        GiftsController,
        MeGiftsController,
        BusinessGiftsController,
        AdminGiftsController,
        // P77 · `CS-8`, `PAY-3`.
        MeSettlementsController,
        EventSettlementController,
        PayLinkController,
        BusinessSettlementsController,
        AdminSettlementsController,
        // P78 · `PAY-1` mobile: /me/store, the two store webhooks, store-price parity.
        ...STORE_CONTROLLERS,
      ],
      providers: [
        // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
        CommerceAnalyticsSource,
        // Stores — none of them exported.
        LedgerStore,
        BillingStore,
        SubscriptionStore,
        InvoiceStore,
        CouponStore,
        ConnectStore,
        WebhookLogStore,

        // The provider adapter, behind its port.
        StripeClient,
        { provide: STRIPE_GATEWAY, useExisting: StripeClient },

        // Services.
        LedgerService,
        { provide: LEDGER, useExisting: LedgerService },
        BillingService,
        CouponService,
        SubscriptionService,
        // TASK-092b · `MON-3`: a lifetime plan, sold once and held for good.
        LifetimePurchaseService,
        // TASK-092g · the checkout's surface and "remove ads" prompt, and the
        // ad-free conversion report.
        SubscriptionAttributionService,
        // TASK-092h · ARPU/ARPPU, cohort LTV and the forecast over the ledger.
        FinanceAnalyticsService,
        DunningService,
        ConnectService,
        // P86b: whether an organizer can be paid, for `modules/rsvp`'s tickets.
        PayoutAccountsProvider,
        { provide: PAYOUT_ACCOUNTS, useExisting: PayoutAccountsProvider },
        // P86b: how `modules/rsvp` hears that a ticket charge settled.
        TicketPaymentAnnouncer,
        // q1033: how `modules/rsvp` refunds a ticket order — through Stripe.
        TicketBillingService,
        { provide: TICKET_BILLING, useExisting: TicketBillingService },
        // P103a · `RSVP-5`: how `modules/rsvp` collects membership dues, and hears back.
        DuesBillingService,
        { provide: DUES_BILLING, useExisting: DuesBillingService },
        DuesPaymentAnnouncer,
        // P103b · `RSVP-5`: how `modules/rsvp` takes a gift to a campaign, and hears back.
        DonationBillingService,
        { provide: DONATION_BILLING, useExisting: DonationBillingService },
        DonationPaymentAnnouncer,
        // TASK-241d · `EVT-22`: an organizer's court prepayment.
        VenueBookingBillingService,
        { provide: VENUE_BOOKING_BILLING, useExisting: VenueBookingBillingService },
        // TASK-330 · `RST-8`: a no-show or late-cancellation fee, and the venue's share of it.
        ReservationFeeBillingService,
        { provide: RESERVATION_FEE_BILLING, useExisting: ReservationFeeBillingService },
        // TASK-338 · `PAY-4`: merchant vouchers — the offers and their review.
        // TASK-340 · `MON-6`: money owed back by a payee after a lost charge.
        PayeeRecoveryService,
        // … and what the sellers outside this module hold back, and say they paid, through.
        { provide: PAYEE_RECOVERIES, useExisting: PayeeRecoveryService },
        VoucherOfferStore,
        VoucherOfferService,
        VoucherStore,
        VoucherBillingService,
        VoucherService,
        VoucherDataRightsContributor,
        VenueBookingPaymentAnnouncer,
        // TASK-244c · `TRN-5`: a player's share of a paid tournament entry.
        TournamentEntryBillingService,
        { provide: TOURNAMENT_ENTRY_BILLING, useExisting: TournamentEntryBillingService },
        TournamentEntryPaymentAnnouncer,
        RefundService,
        FinanceReadModelService,
        // TASK-107b · one brand's own revenue, for its operator's report (ADR-170 §5).
        BrandRevenueProvider,
        { provide: BRAND_REVENUE, useExisting: BrandRevenueProvider },
        // TASK-107i · a brand operator's share of JEIGER's fee, and its payouts (ADR-171).
        BrandRevShareStore,
        BrandRevShareService,
        { provide: BRAND_REV_SHARE, useExisting: BrandRevShareService },

        // P68 · `PAY-2`: the consumables wallet, and the port dating spends through.
        WalletStore,
        WalletService,
        { provide: WALLET, useExisting: WalletService },
        ConsumableCatalogService,
        ConsumablePurchaseService,
        CoinPackCatalogService,
        CoinPurchaseService,

        // P76 · `HOME-5`: gifts, their redemption, payout, refunds and breakage.
        GiftStore,
        GiftAnnouncer,
        GiftService,
        // P106c: a gift's purchase, for the affiliate attribution in `monetization`.
        GiftFactsProvider,
        { provide: GIFT_FACTS, useExisting: GiftFactsProvider },
        GiftCheckoutService,
        // TASK-193 (q1302): whether a shop can be paid for a gift, before one is tried.
        GiftPayabilityService,
        GiftViewsService,
        // P84a · `AI-1`: what to give somebody, from public facts only.
        GiftSuggestionsService,
        GiftDataRightsContributor,

        // P77 · `CS-8`, `PAY-3`: cost-share settlements and the RPS-loser charge.
        SettlementStore,
        SettlementScheduler,
        SettlementAnnouncer,
        SettlementService,
        SettlementPayoutService,
        SettlementPayService,
        SettlementViewsService,
        SettlementEventListener,
        SettlementDataRightsContributor,

        // TASK-092f · `MON-2`: per-group organizer pricing and the free Starter grant.
        OrganizerSeatsService,
        OrganizerSeatsListener,

        // P78 · `PAY-1` mobile: App Store and Google Play purchases.
        ...STORE_PROVIDERS,

        // P79 · `ADS-1`, `ADS-2`: how the ads module takes money, and hears it settled.
        AdBillingService,
        { provide: AD_BILLING, useExisting: AdBillingService },
        AdPaymentAnnouncer,

        // P91b · `MON-3`: how the public API invoices a closed month, and hears it settled.
        ApiBillingService,
        { provide: API_BILLING, useExisting: ApiBillingService },
        ApiPaymentAnnouncer,

        // P106b · `MON-3`: how the partners module charges a monthly statement, and hears it settled.
        PartnerBillingService,
        { provide: PARTNER_BILLING, useExisting: PartnerBillingService },
        PartnerPaymentAnnouncer,

        // TASK-106j · `MON-3`: how data licensing charges a licence's invoice, and hears it settled.
        DataLicenceBillingService,
        { provide: DATA_LICENCE_BILLING, useExisting: DataLicenceBillingService },
        DataLicencePaymentAnnouncer,

        // TASK-107d · `MON-4`: how SDK licensing charges a licence's bills, and hears them settled.
        SdkBillingService,
        { provide: SDK_BILLING, useExisting: SdkBillingService },
        SdkPaymentAnnouncer,

        // P81 · `RST-1`: a reservation's card hold names one of the guest's saved methods.
        CardHoldsService,
        { provide: CARD_HOLDS, useExisting: CardHoldsService },

        // The webhook pipeline.
        InvoiceWebhookHandler,
        SubscriptionWebhookHandler,
        PaymentIntentWebhookHandler,
        DisputeWebhookHandler,
        AccountWebhookHandler,
        WebhookDispatcherService,
        // PDD §17's Commerce counter and the "webhook failures" alert (P40).
        CommerceMetrics,

        /*
         * `AUTH-6`. It does its work in `onModuleInit` and is injected by
         * nothing, which is the point of the pattern — and it is why this
         * module has to be in `api-worker.module.ts` as well as here. A module
         * holding personal data that is absent from a composition root is a
         * module whose rows survive an erasure, silently.
         */
        CommerceDataRightsContributor,

        ...(options.processors ? PROCESSORS : []),
      ],
      exports: [
        // The seams, and nothing else.
        LEDGER,
        STRIPE_GATEWAY,
        // P68: what `modules/dating` spends SuperSwipes, Spotlights and Notes through.
        WALLET,
        // P79: what `modules/ads` bills an advertiser's member and sells a promotion through.
        AD_BILLING,
        // P91b: what the public API charges an application's billing member through.
        API_BILLING,
        // P106b: what the partners module charges a member's billing member through.
        PARTNER_BILLING,
        DATA_LICENCE_BILLING,
        // TASK-107d: what SDK licensing charges a licence's invoices and statements through.
        SDK_BILLING,
        // P81: whether a reservation's card hold names one of the guest's own saved cards.
        CARD_HOLDS,
        // P86b: whether an event's organizer can be paid, before a ticket is sold.
        PAYOUT_ACCOUNTS,
        // P103a: what `modules/rsvp` renews, takes and refunds membership dues through.
        DUES_BILLING,
        // P103b: what `modules/rsvp` takes and refunds donations through.
        DONATION_BILLING,
        VENUE_BOOKING_BILLING,
        // TASK-330: what `modules/restaurant` charges a reservation fee through.
        RESERVATION_FEE_BILLING,
        // TASK-244c: what `modules/tournament` takes and refunds entry fees through.
        TOURNAMENT_ENTRY_BILLING,
        // q1033: what `modules/rsvp` refunds a ticket order through.
        TICKET_BILLING,
        // TASK-340: what a seller's payout holds back for a debt, and says it paid, through.
        PAYEE_RECOVERIES,
        // P106c: what `monetization/affiliates` reads a gift's purchase through.
        GIFT_FACTS,
        // TASK-107b: what `monetization/brands` reads an operator's revenue through.
        BRAND_REVENUE,
        // TASK-107i: what `monetization/brands` reads (and retries) an operator's payouts through.
        BRAND_REV_SHARE,
      ],
    };
  }
}
