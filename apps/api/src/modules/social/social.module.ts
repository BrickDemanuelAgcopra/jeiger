/**
 * `modules/social` — friends, followers, blocks, DMs and the business inbox
 * (PDD §4 `social`, `SOC-1`, `INB-1`).
 *
 * **Opened by P24 with everything `SOC-1` names as P0 and the messaging
 * foundation of `INB-1`.** `SOC-2`'s chat extras and Review-Before-You-Send are
 * P71, `SOC-3`'s calls are a later prompt, `SOC-4`'s event comments and group discussions
 * are P50 — named where it belongs rather than stubbed here. §24's venue and
 * theme-product routing arrived with P44 as `BUSINESS_THREADS`: the requests are
 * `modules/restaurant`'s, the threads they land in are this module's.
 *
 * `@Global()`, and for one reason: **`SOCIAL_GRAPH`**. Feature map §19 requires
 * a block to hide both directions "everywhere — search, dating, groups,
 * events", which is four modules that must be able to ask a question without
 * importing this one. The alternative is each of them importing `SocialModule`,
 * which is the import graph `ConfigModule`, `FlagsModule` and `ContentModule`
 * are `@Global()` to avoid.
 *
 * Five things are exported and no more, and every one is a narrow port or a
 * registry — never a store and never a service:
 *
 * | Export | Asked by | Answers |
 * | --- | --- | --- |
 * | `SOCIAL_GRAPH` | `dating` (P65–67), `group` (P42), `event` (P43), `search`'s people index (P65) | is this pair blocked, who is blocked, are they friends |
 * | `FollowTargetRegistry` | the module that owns a followable entity | claims `collection` (P22's) and `business` (P19's) |
 * | `FriendActivityRegistry` | the module with friend-visible activity | P43's events, §19's "friends' event activity" |
 * | `SUPPORT_CONVERSATIONS` | `trust` (P25) | feature map §38's restricted conversation viewer |
 * | `BUSINESS_THREADS` | `restaurant` (P44) | open a venue-request or theme-notice thread once, and write system lines into it |
 *
 * A module that wants to *send* a message or *place* a block does it over HTTP,
 * never by injecting a service from here.
 *
 * ## The registrations this module makes into other modules' registries
 *
 * - `SocialViewerRelationContributor` → `ViewerRelationRegistry` (P18 built the
 *   seam and named P24 in its header). This is what makes every profile read
 *   honour a block, in both directions, from this prompt on.
 * - `ConversationMediaOwnerContributor` → `MediaOwnerRegistry`, claiming the
 *   `conversation` owner type so §19's chat media and §24's attachments have
 *   somewhere to hang.
 * - `SocialDataRightsContributor` → `DataRightsRegistry` (`AUTH-6`). A module
 *   holding personal data that is absent from a composition root is a module
 *   whose rows survive an erasure, silently — see `api-worker.module.ts`.
 * - `UserFollowTargetContributor` → its own `FollowTargetRegistry`, claiming
 *   `user`. `collection` and `business` stay unclaimed, so following either is
 *   refused with a log line naming the module that has to register.
 *
 * ## What it asks of `modules/trust` (P25)
 *
 * `MessageService` injects `RESTRICTIONS` and refuses a send from an account
 * `TS-2` has restricted from messaging. It is a port rather than a `@Requires()`
 * because a direct message is not a `FeatureKey` and must never become one —
 * see `restriction.port.ts`. The dependency points both ways between these two
 * modules and neither is an import: each injects one token the other provides.
 *
 * ## `forRoot({ processors, gateways })` — two axes, and they are not the same one
 *
 * `processors` is the `api-core` / `api-worker` split every module here uses:
 * `BullModule.registerQueue` is what turns the `@Processor('messaging-retention')`
 * provider into a running worker, and without it the retention job sits in the
 * queue forever with nothing saying why. `MessageRetentionScheduler` is
 * likewise worker-only — a schedule with no worker is a queue that fills up
 * silently.
 *
 * `gateways` is the second axis and it is not the same axis. A Socket.IO
 * gateway needs an HTTP server to attach to; `api-worker` has none. So the two
 * broadcaster tokens are bound either to the gateways or to the explicit no-op
 * implementations, and `MessageService` depends on three methods rather than on
 * whether it happens to be running somewhere with a socket server. A worker
 * publishing to sockets nobody is connected to would be a silent no-op anyway;
 * making it an explicit one is what stops somebody wiring a second Socket.IO
 * server into a process with no listener.
 */

import { BullModule } from '@nestjs/bullmq';
import { Global, Module, type DynamicModule, type Provider } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { BlockService } from './blocks/block.service.js';
import { BlockStore } from './blocks/block.store.js';
import { BlocksController } from './blocks/blocks.controller.js';
import { SOCIAL_GRAPH } from './blocks/social-graph.port.js';
import { SocialGraphService } from './blocks/social-graph.service.js';
import { SocialViewerRelationContributor } from './blocks/social-viewer-relation.contributor.js';
import { ConversationParticipantRow } from './entities/conversation-participant.entity.js';
import { ConversationRow } from './entities/conversation.entity.js';
import { FollowRow } from './entities/follow.entity.js';
import { ForumReplyRow, ForumThreadRow } from './entities/forum.entity.js';
import { FriendshipRow } from './entities/friendship.entity.js';
import { UserBlockRow } from './entities/user-block.entity.js';
import { UserReportRow } from './entities/user-report.entity.js';
import { FollowTargetRegistry } from './follows/follow-target.registry.js';
import { FOLLOWER_AUDIENCE } from './follows/follower-audience.port.js';
import { FollowerAudienceSource } from './follows/follower-audience.provider.js';
import { FollowService } from './follows/follow.service.js';
import { FollowStore } from './follows/follow.store.js';
import { FollowsController } from './follows/follows.controller.js';
import { UserFollowTargetContributor } from './follows/user-follow-target.contributor.js';
import { AdminForumController } from './forum/admin-forum.controller.js';
import { ForumDataRightsContributor } from './forum/forum-data-rights.contributor.js';
import { ForumEnforcementListener } from './forum/forum-enforcement.listener.js';
import { ForumController } from './forum/forum.controller.js';
import { ForumService } from './forum/forum.service.js';
import { ForumStore } from './forum/forum.store.js';
import { FriendActivityRegistry } from './friends/friend-activity.registry.js';
import { FriendInviteeSource } from './friends/friend-invitee.source.js';
import { FriendService } from './friends/friend.service.js';
import { FriendStore } from './friends/friend.store.js';
import { FriendsController } from './friends/friends.controller.js';
import { CHAT_BROADCASTER, NOOP_CHAT_BROADCASTER } from './gateways/chat-broadcaster.port.js';
import { ChatGateway } from './gateways/chat.gateway.js';
import {
  NOOP_NOTIFICATION_BROADCASTER,
  NOTIFICATION_BROADCASTER,
} from './gateways/notification-broadcaster.port.js';
import { NotificationsGateway } from './gateways/notifications.gateway.js';
import { InboxAutomationController } from './inbox/automation/inbox-automation.controller.js';
import { InboxAutomationListener } from './inbox/automation/inbox-automation.listener.js';
import { InboxAutomationScheduler } from './inbox/automation/inbox-automation.scheduler.js';
import { InboxAutomationService } from './inbox/automation/inbox-automation.service.js';
import { InboxAutomationStore } from './inbox/automation/inbox-automation.store.js';
import { ReplyDraftService } from './inbox/automation/reply-draft.service.js';
import { BusinessInboxController } from './inbox/business-inbox.controller.js';
import { BusinessInboxService } from './inbox/business-inbox.service.js';
import { ConversationMediaOwnerContributor } from './messaging/conversation-media-owner.contributor.js';
import { ConversationService } from './messaging/conversation.service.js';
import { ConversationStore } from './messaging/conversation.store.js';
import { ConversationsController } from './messaging/conversations.controller.js';
import { MessageService } from './messaging/message.service.js';
import { ChatExtrasController } from './messaging/extras/chat-extras.controller.js';
import { ChatExtrasService } from './messaging/extras/chat-extras.service.js';
import { GiphyAdapter } from './messaging/extras/gif-provider.js';
import { MESSAGE_REVIEW } from './messaging/review/message-review.port.js';
import { MessageReviewService } from './messaging/review/message-review.service.js';
import { MessageStore } from './messaging/message.store.js';
import { MessagingRulesService } from './messaging/messaging-rules.service.js';
import { MessageRetentionProcessor } from './messaging/retention/message-retention.processor.js';
import { MessageRetentionScheduler } from './messaging/retention/message-retention.scheduler.js';
import { SpamLimiterService } from './messaging/spam-limiter.service.js';
import { SocialDataRightsContributor } from './social-data-rights.contributor.js';
import { SUPPORT_CONVERSATIONS } from '../trust/support/support-conversations.port.js';
import { BUSINESS_THREADS } from './inbox/business-threads.port.js';
import { EVENT_CHATS } from './messaging/event-chats.port.js';
import { ConversationRulesRegistry } from './messaging/conversation-rules.registry.js';
import { MATCH_CHATS } from './messaging/match-chats.port.js';
import { MatchChatsService } from './messaging/match-chats.service.js';
import { EventChatsService } from './messaging/event-chats.service.js';
import { BusinessThreadsService } from './inbox/business-threads.service.js';
import { SupportConversationsService } from './support/support-conversations.service.js';
import { SocialEvents } from './social.events.js';
import { SocialAnalyticsSource } from './analytics/social-analytics.source.js';
import { FollowerAudienceRules } from './follows/follower-audience-rules.js';
import { CallRow, CallQualityReportRow } from './entities/call.entity.js';
import { AdminCallsController } from './calls/admin-calls.controller.js';
import { CallDataRightsContributor } from './calls/call-data-rights.contributor.js';
import { CallSocketRelay } from './calls/call-socket.relay.js';
import { CallTimerProcessor } from './calls/call-timer.processor.js';
import { CallStore } from './calls/call.store.js';
import { CallService, CALLS_QUEUE } from './calls/call.service.js';
import { CallsController } from './calls/calls.controller.js';
import { JitsiTokenService } from './calls/jitsi-provider.js';

/** The classes only `api-worker` instantiates. */
const PROCESSORS: Provider[] = [
  MessageRetentionProcessor,
  MessageRetentionScheduler,
  // TASK-332 · `INB-2`: the follow-up sweep, on the same queue under its own job name.
  InboxAutomationScheduler,
  // TASK-104a · `SOC-3`: a ring nobody answered, a call at its cap.
  CallTimerProcessor,
];

/** The classes only a process with an HTTP server can hold. */
const GATEWAYS: Provider[] = [
  ChatGateway,
  NotificationsGateway,
  // TASK-104a · `SOC-3`: the one path from a call's move to a socket.
  CallSocketRelay,
];

export interface SocialModuleOptions {
  /**
   * Whether this process *drains* the retention queue and registers its
   * schedule, or only enqueues onto it.
   */
  readonly processors: boolean;
  /**
   * Whether this process serves the two PDD §14 namespaces.
   *
   * True in `api-core`, which has an HTTP server for Socket.IO to attach to;
   * false in `api-worker`, which does not.
   */
  readonly gateways: boolean;
}

@Global()
@Module({})
export class SocialModule {
  static forRoot(options: SocialModuleOptions): DynamicModule {
    return {
      module: SocialModule,
      imports: [
        TypeOrmModule.forFeature([
          FriendshipRow,
          FollowRow,
          UserBlockRow,
          UserReportRow,
          ConversationRow,
          ConversationParticipantRow,
          // P88b · `SOC-4`: the Talk forum.
          ForumThreadRow,
          ForumReplyRow,
          // TASK-104a · `SOC-3`: voice and video calls.
          CallRow,
          CallQualityReportRow,
        ]),
        ...(options.processors
          ? [
              BullModule.registerQueue({ name: 'messaging-retention' }),
              BullModule.registerQueue({ name: CALLS_QUEUE }),
            ]
          : []),
      ],
      /*
       * Registered unconditionally, the `ContentModule` shape: `api-worker` is
       * an application *context* with no HTTP server, so the controllers it
       * instantiates serve nothing. Gating them on `gateways` would tie two
       * unrelated facts together and make the worker's graph differ from the
       * API's for no reason.
       */
      controllers: [
        FriendsController,
        FollowsController,
        BlocksController,
        ConversationsController,
        BusinessInboxController,
        // TASK-332 · `INB-2`: its own paths, so `inbox/:conversationId` cannot answer them.
        InboxAutomationController,
        // P71 · `SOC-2`: GIF search and the Question Game catalogue.
        ChatExtrasController,
        // P88b · `SOC-4`: the Talk forum, and its Content ▸ Talk console.
        ForumController,
        AdminForumController,
        // TASK-104a · `SOC-3`: calls, and the read-only Social ▸ Calls API.
        CallsController,
        AdminCallsController,
      ],
      providers: [
        // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
        SocialAnalyticsSource,
        // Stores.
        FriendStore,
        FollowStore,
        // P101g · `ADS-3`: the `followers` audience rule, answered for one viewer at a serve.
        FollowerAudienceRules,
        BlockStore,
        ConversationStore,
        MessageStore,

        // Registries this module owns.
        FollowTargetRegistry,
        FriendActivityRegistry,

        // Services.
        MessagingRulesService,
        SpamLimiterService,
        SocialEvents,
        FriendService,
        // TASK-170 · `EVT-11`: accepted friends for the event invitee picker.
        FriendInviteeSource,
        FollowService,
        BlockService,
        SocialGraphService,
        BusinessInboxService,
        // TASK-332 · `INB-2`: automatic messages in a business thread.
        InboxAutomationStore,
        InboxAutomationService,
        InboxAutomationListener,
        // TASK-333 · a draft for the reply box; it sends nothing.
        ReplyDraftService,
        ConversationService,
        MessageService,

        /*
         * P71 · `SOC-2`. The chat extras (GIFs through the provider port,
         * voice notes, the Question Game) and Review Before You Send, which
         * the dating Note asks too — hence `MESSAGE_REVIEW` below.
         */
        GiphyAdapter,
        ChatExtrasService,
        MessageReviewService,
        { provide: MESSAGE_REVIEW, useExisting: MessageReviewService },

        /*
         * P25 · `TS-1`. Feature map §38's restricted conversation viewer, bound
         * here because this module owns `conversations` and `messages` and
         * `modules/trust` — which owns the console, the permission, the
         * mandatory reason and the `admin_audit` row — may not read either.
         * The direction is the one every port in this repository takes: the
         * module with the rows answers, the module with the policy asks.
         */
        SupportConversationsService,

        /*
         * P88b · `SOC-4`. The Talk forum: threads on a city's board, filed
         * under a taxonomy category. Nothing here is exported — no other module
         * asks the forum anything; trust decides about a `talk_post` through
         * `trust.action`, which `ForumEnforcementListener` applies.
         */
        ForumStore,
        ForumService,
        ForumEnforcementListener,
        ForumDataRightsContributor,

        /*
         * TASK-104a · `SOC-3`. Voice and video calls: the machine, the
         * self-hosted Jitsi room tokens (ADR-156) and erasure. The socket relay
         * is gateway-only (`GATEWAYS`); the timers are worker-only
         * (`PROCESSORS`). Nothing is exported.
         */
        CallStore,
        CallService,
        JitsiTokenService,
        CallDataRightsContributor,

        /*
         * The four registrations into other modules' registries. Each does its
         * work in `onModuleInit` and is injected by nothing, which is the point
         * of the pattern — see the header.
         */
        SocialViewerRelationContributor,
        ConversationMediaOwnerContributor,
        SocialDataRightsContributor,
        UserFollowTargetContributor,

        { provide: SOCIAL_GRAPH, useExisting: SocialGraphService },
        { provide: SUPPORT_CONVERSATIONS, useExisting: SupportConversationsService },

        /*
         * P82 · `PAGE-1`. A business post reaches the accounts that follow the
         * listing, and `follows` is this module's table. A read port rather
         * than a registry, because the caller must *read* a list this module
         * owns rather than extend one.
         */
        FollowerAudienceSource,
        { provide: FOLLOWER_AUDIENCE, useExisting: FollowerAudienceSource },

        /*
         * P44 · `INB-1`. Venue requests and theme-product notices land in the
         * business inbox; the requests are `modules/restaurant`'s rows and the
         * threads are this module's, so the owner opens them.
         */
        BusinessThreadsService,
        { provide: BUSINESS_THREADS, useExisting: BusinessThreadsService },
        // P50. The event chat: the event module decides who is in it.
        EventChatsService,
        { provide: EVENT_CHATS, useExisting: EventChatsService },
        /*
         * P67 · `DATE-4`. The match chat: the dating module decides that there
         * is a match and who is in it (`MATCH_CHATS`), and on every send
         * whether the sender may write (`ConversationRulesRegistry`, which
         * refuses a gated kind nobody governs).
         */
        ConversationRulesRegistry,
        MatchChatsService,
        { provide: MATCH_CHATS, useExisting: MatchChatsService },

        /*
         * The two broadcaster tokens. Bound to the gateways where there is an
         * HTTP server and to explicit no-ops where there is not, so
         * `MessageService` never has to ask whether broadcasting is available.
         */
        ...(options.gateways
          ? [
              ...GATEWAYS,
              { provide: CHAT_BROADCASTER, useExisting: ChatGateway },
              { provide: NOTIFICATION_BROADCASTER, useExisting: NotificationsGateway },
            ]
          : [
              { provide: CHAT_BROADCASTER, useValue: NOOP_CHAT_BROADCASTER },
              { provide: NOTIFICATION_BROADCASTER, useValue: NOOP_NOTIFICATION_BROADCASTER },
            ]),

        ...(options.processors ? PROCESSORS : []),
      ],
      exports: [
        // The ten seams, and nothing else (P50 added EVENT_CHATS; P67 added
        // MATCH_CHATS and the rules registry; P71 MESSAGE_REVIEW; P82
        // FOLLOWER_AUDIENCE). A module that wants to send a message does it over HTTP.
        SOCIAL_GRAPH,
        FollowTargetRegistry,
        FriendActivityRegistry,
        SUPPORT_CONVERSATIONS,
        BUSINESS_THREADS,
        EVENT_CHATS,
        MATCH_CHATS,
        ConversationRulesRegistry,
        // P71: Review Before You Send, for the dating Note.
        MESSAGE_REVIEW,
        // P82: who follows a business, for the post promotion.
        FOLLOWER_AUDIENCE,
      ],
    };
  }
}
