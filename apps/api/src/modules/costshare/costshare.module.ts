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
 * It holds no personal data — no contact, no account id (the transition log
 * records `actor_kind`, never who) — so it registers no `DataRightsRegistry`
 * contributor. It is still in `api-worker.module.ts`, for the processor and
 * the `event.cancelled` consumer.
 */

import { BullModule } from '@nestjs/bullmq';
import { Module, type DynamicModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminCostShareSchemesController } from './admin-cost-share-schemes.controller.js';
import { CostShareController } from './cost-share.controller.js';
import { CostShareEvents } from './cost-share.events.js';
import { CostShareStore } from './cost-share.store.js';
import {
  CostShareSchemeRow,
  EventCostShareRow,
  EventStateTransitionRow,
  ProposalRoundRow,
} from './entities/cost-share.entity.js';
import { EstimateService } from './estimate/estimate.service.js';
import { InvitationContentService } from './invitations/invitation-content.service.js';
import { InvitationDispatcher } from './invitations/invitation-dispatcher.service.js';
import { InvitationRespondedListener } from './invitations/invitation-responded.listener.js';
import { InvitationService } from './invitations/invitation.service.js';
import { InvitationsController } from './invitations/invitations.controller.js';
import { MyInvitationController } from './invitations/my-invitation.controller.js';
import { CostShareCancelListener } from './negotiation/cost-share-cancel.listener.js';
import { InviteExpiryProcessor } from './negotiation/invite-expiry.processor.js';
import { COSTSHARE_QUEUE, NegotiationService } from './negotiation/negotiation.service.js';
import { SchemeCatalogService } from './schemes/scheme-catalog.service.js';

export interface CostShareModuleOptions {
  /** Whether this process drains the `costshare` queue. `true` only in `api-worker`. */
  readonly processors: boolean;
}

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
        ]),
        ...(options.processors ? [BullModule.registerQueue({ name: COSTSHARE_QUEUE })] : []),
      ],
      controllers: [
        CostShareController,
        AdminCostShareSchemesController,
        InvitationsController,
        MyInvitationController,
      ],
      providers: [
        CostShareStore,
        CostShareEvents,
        SchemeCatalogService,
        EstimateService,
        NegotiationService,
        CostShareCancelListener,
        InvitationContentService,
        InvitationDispatcher,
        InvitationService,
        InvitationRespondedListener,
        ...(options.processors ? [InviteExpiryProcessor] : []),
      ],
    };
  }
}
