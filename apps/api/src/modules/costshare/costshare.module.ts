/**
 * `modules/costshare` — schemes, apportionment, the estimated cost and the
 * negotiation state machines (PDD §4 `costshare`; `CS-1`, `CS-2`, `CS-3`,
 * `CS-7`, `EVT-7`; P45, ADR-053).
 *
 * ## `forRoot({ processors })`
 *
 * One queue, `costshare`, whose only job is the invitation expiry. `api-core`
 * enqueues it at send (`processors: false`); `api-worker` drains it
 * (`processors: true`), and `BullModule.registerQueue` is what turns the
 * `@Processor()` into a running worker there — without it every expiry would
 * wait forever and nothing would say so.
 *
 * ## Invitations (P46)
 *
 * `InvitationDispatcher` sends the links a send mints; `InvitationService`
 * answers the form by link (`/i/:eventId`, public) and in-app
 * (`/events/:eventId/invitation`); `InvitationRespondedListener` tells the
 * organizer about each answer. `PROFILE_NAMES`, `MEDIA_CARDS` and
 * `NotificationsService` join the list below — all `@Global()` exports.
 *
 * ## What it reaches for
 *
 * `EVENT_NEGOTIATION` (event, P45's addition) for the event's state, shares and
 * list; `ProductService` and `VenueService` (business) for prices;
 * `EntitlementResolver` for a scheme's capability; `ConfigStore`,
 * `AuditService`, `QueueService`, `EventBusPublisher`. Every one an exported
 * service or port of a `@Global()` module, so this module imports nothing.
 *
 * ## The renegotiation loop (P47)
 *
 * `ProposalDecisionService` approves and rejects counter-proposals and lapses
 * undecided rounds (`round-expiry`, same queue); `EventResponsesService` is the
 * organizer console; `ProposalNotifier` sends each step's notice.
 * `EventFunnelRecorder` (analytics) joins the list of `@Global()` exports.
 *
 * Until P47 it held no personal data. `proposal_rounds.decided_by` is an
 * account id, so `CostShareDataRightsContributor` registers its erasure and
 * export — which reaches the sweep because this module is in
 * `api-worker.module.ts` (for the processor and the `event.cancelled` consumer).
 */

import { BullModule } from '@nestjs/bullmq';
import { Global, Module, type DynamicModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminCostShareSchemesController } from './admin-cost-share-schemes.controller.js';
import { AdminProposalsController } from './admin-proposals.controller.js';
import { CostShareController } from './cost-share.controller.js';
import { CostShareDataRightsContributor } from './costshare-data-rights.contributor.js';
import { CostShareEvents } from './cost-share.events.js';
import { CostShareStore } from './cost-share.store.js';
import {
  CostShareSchemeRow,
  EventCostShareRow,
  EventStateTransitionRow,
  ProposalRoundRow,
  RpsPaymentConfirmationRow,
} from './entities/cost-share.entity.js';
import { EstimateService } from './estimate/estimate.service.js';
import { InvitationContentService } from './invitations/invitation-content.service.js';
import { InvitationDispatcher } from './invitations/invitation-dispatcher.service.js';
import { InvitationRespondedListener } from './invitations/invitation-responded.listener.js';
import { InvitationResendService } from './invitations/invitation-resend.service.js';
import { InvitationService } from './invitations/invitation.service.js';
import { InvitationsController } from './invitations/invitations.controller.js';
import { MyInvitationController } from './invitations/my-invitation.controller.js';
import { ProposalNotifier } from './invitations/proposal-notifier.service.js';
import { PublishAndSendService } from './invitations/publish-and-send.service.js';
import { CostShareCancelListener } from './negotiation/cost-share-cancel.listener.js';
import { InviteExpiryProcessor } from './negotiation/invite-expiry.processor.js';
import { RPS_BINDING } from './binding/rps-binding.port.js';
import { RpsBindingProvider } from './binding/rps-binding.provider.js';
import { RpsPaymentService } from './binding/rps-payment.service.js';
import { RpsPaymentController } from './rps-payment.controller.js';
import { COST_SHARE_SETTLEMENT } from './settlement/cost-share-settlement.port.js';
import { CostShareSettlementProvider } from './settlement/cost-share-settlement.provider.js';
import { COSTSHARE_QUEUE, NegotiationService } from './negotiation/negotiation.service.js';
import { ProposalDecisionService } from './negotiation/proposal-decision.service.js';
import { ProposalsController } from './proposals.controller.js';
import { EventResponsesService } from './responses/event-responses.service.js';
import { SchemeCatalogService } from './schemes/scheme-catalog.service.js';

export interface CostShareModuleOptions {
  /** Whether this process drains the `costshare` queue. `true` only in `api-worker`. */
  readonly processors: boolean;
}

/*
 * `@Global()` since P58, for one export — the arrangement `EventModule` adopted
 * at P44 and for the same reason stated there.
 *
 * `RPS_BINDING` is a narrow write port: `modules/game` decides who lost and
 * asks this module what that costs (`RPS-5`). Making it global lets the game
 * module inject a token and import nothing, where importing
 * `CostShareModule.forRoot(...)` would instantiate this module a second time —
 * a second `InviteExpiryProcessor` in the worker, and two of everything else.
 */
@Global()
@Module({})
export class CostShareModule {
  static forRoot(options: CostShareModuleOptions): DynamicModule {
    return {
      module: CostShareModule,
      imports: [
        TypeOrmModule.forFeature([
          CostShareSchemeRow,
          EventCostShareRow,
          EventStateTransitionRow,
          ProposalRoundRow,
          RpsPaymentConfirmationRow,
        ]),
        ...(options.processors ? [BullModule.registerQueue({ name: COSTSHARE_QUEUE })] : []),
      ],
      controllers: [
        CostShareController,
        AdminCostShareSchemesController,
        InvitationsController,
        MyInvitationController,
        ProposalsController,
        // P55 · §40's Events ▸ Cost-Share Proposals.
        AdminProposalsController,
        // TASK-211 · `RPS-5`: the loser confirms before anybody pays.
        RpsPaymentController,
      ],
      providers: [
        CostShareStore,
        CostShareEvents,
        SchemeCatalogService,
        EstimateService,
        NegotiationService,
        // TASK-170 · `EVT-12`: Send publishes only if the invitations go out (q1263).
        PublishAndSendService,
        CostShareCancelListener,
        InvitationContentService,
        InvitationDispatcher,
        InvitationService,
        InvitationResendService,
        InvitationRespondedListener,
        ProposalNotifier,
        ProposalDecisionService,
        EventResponsesService,
        CostShareDataRightsContributor,
        // P58 · `RPS-5`: the game decides who lost, this module decides what
        // that costs. The port is declared here because the shares are here.
        RpsBindingProvider,
        { provide: RPS_BINDING, useExisting: RpsBindingProvider },
        RpsPaymentService,
        // P77 · `CS-8`: the agreed terms a settlement charges, read-only.
        CostShareSettlementProvider,
        { provide: COST_SHARE_SETTLEMENT, useExisting: CostShareSettlementProvider },
        ...(options.processors ? [InviteExpiryProcessor] : []),
      ],
      exports: [RPS_BINDING, COST_SHARE_SETTLEMENT],
    };
  }
}
