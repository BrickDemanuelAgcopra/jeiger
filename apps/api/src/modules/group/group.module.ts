/**
 * `modules/group` — groups, the §10 approval workflow, privacy, membership and
 * the organizer roles (PDD §4, `GRP-1`, `GRP-2`, `GRP-3`).
 *
 * ## P42 fills in a module that six other prompts have been waiting on
 *
 * The folder has held a README and nothing else since P04, and its absence is
 * visible all over the graph. Every one of these was built with a note saying
 * "P42":
 *
 * | Seam | What it did without this module | Owner |
 * |---|---|---|
 * | `SearchDocumentRegistry`'s `group` index | logged "No document source" once and maintained nothing | P21 |
 * | `MEDIA_OWNER_TYPES`' `group` entry | 403 on every upload | P17 |
 * | `POLICY_SCAN`'s second caller | a port with one user | P25 |
 * | `ModerationQueueRegistry` | half of §31 row 5's board | P25 |
 * | `DELEGATED_ACTIONS`' `suspend_group`/`close_group` | recorded and never carried out | P25 |
 * | `group.updated` | a subscription with no publisher | P21 |
 *
 * Filling them in is most of what this module does that is not a route.
 *
 * ## Not `forRoot`, and `@Global()` for one port
 *
 * **No `forRoot`** because there is no background work to split between
 * `api-core` and `api-worker`: no queue, no processor, no scheduler. The
 * approval queue is a `status` column read on demand, not a job. A `forRoot`
 * whose options object had no members would be ceremony.
 *
 * **`@Global()` since P43**, and for one export: `GROUP_EVENTS`. Until then
 * nothing injected anything from here and every arrow pointed outward. P43's
 * event engine is the first caller, and `@Global()` rather than `EventModule`
 * importing this one for the reason every exported port in the graph gives —
 * `SearchModule`, `ContentModule`, `ProfileModule` — an import line that
 * expresses nothing, repeated in every composition root that holds both.
 * TASK-092f adds a second: `ORGANIZER_GROUPS`, the billable group count and a
 * group's primary organizer, for commerce's per-group pricing (ADR-125).
 *
 * ## What it reaches for, and how
 *
 * | Dependency | Why | Reached through |
 * |---|---|---|
 * | `ConfigStore` | every length, limit and policy (§10's Super Admin column) | `@Global()` `ConfigModule` |
 * | `AuditService` | every decision, in its own transaction | `@Global()` `ConfigModule` |
 * | `RbacService` | the organizer roles, and every scoped permission check | `@Global()` `ConfigModule` |
 * | `CategoryService`, `TopicService` | a group's category and its topics | `@Global()` `TaxonomyModule` |
 * | `LocationService` | the config region, the currency, the duplicate centroids | `@Global()` `GeoModule` |
 * | `MEDIA_LOOKUP` | §10's photo requirement | `@Global()` `ContentModule` |
 * | `MediaOwnerRegistry` | claiming the `group` owner type | `@Global()` `ContentModule` |
 * | `PROFILE_NAMES` | naming who asked to join | `@Global()` `ProfileModule` |
 * | `NotificationsService` | §32's join request and approval | `@Global()` `NotificationModule` |
 * | `SearchDocumentRegistry` | `group_index` | `@Global()` `SearchModule` |
 * | `POLICY_SCAN`, `ModerationQueueRegistry` | §10's policy scan and §31's board | `@Global()` `TrustModule`, **`@Optional()`** |
 * | `DataRightsRegistry` | `AUTH-6` erasure and export | `@Global()` `infra` |
 * | `EventBusPublisher` | `group.updated` | `@Global()` `infra` |
 *
 * **Two of them are `@Optional()`, and it is not defensiveness.**
 * `TrustModule` is not in the `indexer` deployable, which imports this module
 * for `GroupSearchContributor` alone — a required `POLICY_SCAN` would make the
 * indexer fail to boot for want of a scan it would never run. Both degrade the
 * way their own contracts say: no findings, and a queue that is not on the
 * board.
 *
 * ## The five registrations it makes
 *
 * Providers injected by nothing, doing their work in `onModuleInit` — the
 * pattern `ProfileModule` and `BusinessModule` both use:
 *
 * - `GroupSearchContributor` claims `group_index`. **A module absent from the
 *   `indexer` root is a module whose rows are never indexed**, which
 *   `test/composition-roots.test.ts` is what catches.
 * - `GroupMediaOwnerContributor` claims `MEDIA_OWNER_TYPES`' `group` entry.
 * - `GroupDataRightsContributor` answers for erasure and export. **This is why
 *   `GroupModule` is in `api-worker.module.ts`**: CLAUDE.md's rule is that "a
 *   module absent from `api-worker.module.ts` is a module whose rows survive an
 *   erasure, silently".
 * - `GroupQueueContributor` puts §10's approval queue on §31's board.
 * - `GroupEnforcementListener` is not a registration but the same shape: it
 *   consumes `trust.action` and is the reason `suspend_group` and `close_group`
 *   stop being recorded-and-not-carried-out. In **every** process, for the
 *   reason `TrustEnforcementListener` records — a decision published while the
 *   consumer was absent is one nothing ever applies.
 */

import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminGroupsController } from './admin-groups.controller.js';
import { GroupActivityService } from './activity/group-activity.service.js';
import { GroupApprovalService } from './approval/group-approval.service.js';
import { GroupDuplicateService } from './approval/group-duplicate.service.js';
import { GroupQueueContributor } from './approval/group-queue.contributor.js';
import { GroupDataRightsContributor } from './group-data-rights.contributor.js';
import { GroupEvents } from './group.events.js';
import { GROUP_EVENTS } from './group-events.port.js';
import { GroupEventsProvider } from './group-events.provider.js';
import { ORGANIZER_GROUPS } from './organizer-groups.port.js';
import { OrganizerGroupsProvider } from './organizer-groups.provider.js';
import { ORGANIZER_SUBJECTS } from '../entitlement/can/organizer-subject.js';
import { OrganizerSubjectsProvider } from './organizer-subjects.provider.js';
import { GroupListingController } from './group-listing.controller.js';
import { MeGroupsController } from './me-groups.controller.js';
import { GroupMembersController } from './group-members.controller.js';
import { GroupOrganizersController } from './group-organizers.controller.js';
import { GroupBroadcastAudience } from './broadcasts/group-broadcast-audience.js';
import { GroupSegmentRules } from './segments/group-segment-rules.js';
import { GroupInviteeSource } from './group-invitee.source.js';
import { GroupStore } from './group.store.js';
// P82 · `PAGE-1` — §25's group branding and its sponsors.
import { AdminSponsorsController } from './sponsors/admin-sponsors.controller.js';
import { GroupBrandingController } from './sponsors/group-branding.controller.js';
import { GroupBrandingService } from './sponsors/group-branding.service.js';
import { GroupUpgradesService } from './sponsors/group-upgrades.service.js';
import { SponsorRow } from './sponsors/sponsor.entity.js';
import { SponsorService } from './sponsors/sponsor.service.js';
import { SponsorStore } from './sponsors/sponsor.store.js';
import { GroupViewerService } from './group-viewer.service.js';
import { GroupsController } from './groups.controller.js';
import { GroupMemberRow } from './entities/group-member.entity.js';
import { GroupQuestionRow } from './entities/group-question.entity.js';
import { GroupRow } from './entities/group.entity.js';
import { GroupService } from './listing/group.service.js';
import { GroupMediaOwnerContributor } from './media/group-media-owner.contributor.js';
import { GroupMembershipService } from './membership/group-membership.service.js';
import { GroupAffinityContributor } from './search/group-affinity.contributor.js';
import { GroupSearchContributor } from './search/group-search.contributor.js';
import { GroupEnforcementListener } from './trust/group-enforcement.listener.js';
import { DiscussionDataRightsContributor } from './discussions/discussion-data-rights.contributor.js';
import { DiscussionEnforcementListener } from './discussions/discussion-enforcement.listener.js';
import { DiscussionService } from './discussions/discussion.service.js';
import { DiscussionStore } from './discussions/discussion.store.js';
import {
  GroupDiscussionRepliesController,
  GroupDiscussionReportsController,
  GroupDiscussionsController,
} from './discussions/discussions.controller.js';
import {
  GroupDiscussionFollowRow,
  GroupDiscussionLikeRow,
  GroupDiscussionReplyLikeRow,
  GroupDiscussionReplyRow,
  GroupDiscussionReportRow,
  GroupDiscussionRow,
  GroupStatisticsRow,
  OrganizerReputationRow,
} from './entities/group-discussion.entity.js';
import {
  AdminOrganizerReputationController,
  GroupStatisticsController,
  OrganizerRecognitionController,
} from './insights/group-insights.controller.js';
import { GroupInsightsStore } from './insights/group-insights.store.js';
import { GroupOrganizerSignalContributor } from './insights/group-organizer-signal.contributor.js';
import { GroupStatisticsService } from './insights/group-statistics.service.js';
import { OrganizerReputationService } from './insights/organizer-reputation.service.js';
import { GroupSignalRegistry } from './signals/group-signal.registry.js';
import { GroupAnalyticsSource } from './analytics/group-analytics.source.js';
// P100a · `NET-1` — Pro Networks (feature map §27 row 2; ADR-135).
import { AdminNetworksController } from './networks/admin-networks.controller.js';
import {
  NetworkDataRightsContributor,
  NetworkMediaOwnerContributor,
  NetworkScopeParents,
} from './networks/network-contributors.js';
import { NetworkGroupRow, NetworkRow } from './networks/network.entity.js';
import { NetworkGroupsService } from './networks/network-groups.service.js';
import { NetworkService } from './networks/network.service.js';
import { NetworkBroadcastAudience } from './networks/network-broadcast-audience.js';
import { NETWORK_ANALYTICS } from './networks/network-analytics.port.js';
import { NetworkAnalyticsProvider } from './networks/network-analytics.provider.js';
import { NETWORK_API_OWNERS } from './networks/network-api-owners.port.js';
import { NetworkApiOwnersProvider } from './networks/network-api-owners.provider.js';
import { NETWORK_EVENTS } from './networks/network-events.port.js';
import { NetworkEventsProvider } from './networks/network-events.provider.js';
import { NetworkSponsorsController } from './networks/network-sponsors.controller.js';
import { NetworkStore } from './networks/network.store.js';
import {
  GroupNetworkController,
  MeNetworksController,
  NetworksController,
} from './networks/networks.controller.js';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      GroupRow,
      GroupQuestionRow,
      GroupMemberRow,
      // P50.
      GroupDiscussionRow,
      GroupDiscussionReplyRow,
      GroupDiscussionLikeRow,
      GroupDiscussionReplyLikeRow,
      GroupDiscussionFollowRow,
      GroupDiscussionReportRow,
      GroupStatisticsRow,
      OrganizerReputationRow,
      // P82 · `PAGE-1`.
      SponsorRow,
      // P100a · `NET-1`.
      NetworkRow,
      NetworkGroupRow,
    ]),
  ],
  controllers: [
    /*
     * `GroupsController` first. It declares `GET /groups/:idOrSlug`, and Nest
     * registers routes in the order controllers are listed — but the other
     * three all declare `groups/:groupId/…` sub-paths, which are strictly
     * longer, so no pattern here can swallow another. Listed in the order a
     * reader meets them rather than to resolve a conflict.
     */
    GroupsController,
    GroupListingController,
    /*
     * P82 · `PAGE-1`. Declares `groups/:groupId/branding` and
     * `groups/:groupId/sponsors`, neither of which any other controller here
     * touches — and `sponsors/order` before `sponsors/:sponsorId` inside it.
     */
    GroupBrandingController,
    AdminSponsorsController,
    GroupMembersController,
    GroupOrganizersController,
    // P51. The organizer console’s source.
    MeGroupsController,
    AdminGroupsController,
    // P50 · GRP-4.
    GroupDiscussionsController,
    GroupDiscussionRepliesController,
    GroupDiscussionReportsController,
    GroupStatisticsController,
    OrganizerRecognitionController,
    AdminOrganizerReputationController,
    /*
     * P100a · `NET-1`. `networks/…` and `me/networks` are paths nothing else
     * declares; `groups/:groupId/network-invitations…` and
     * `groups/:groupId/network/leave` are strictly longer than every group
     * route that could match their prefix.
     */
    NetworksController,
    MeNetworksController,
    GroupNetworkController,
    AdminNetworksController,
    // P100b · `NET-1`: a network's sponsors.
    NetworkSponsorsController,
  ],
  providers: [
    // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
    GroupAnalyticsSource,
    GroupStore,
    // TASK-170 · `EVT-11`: members of your groups for the event invitee picker.
    GroupInviteeSource,
    // P100a · `NET-1`: Pro Networks, and their three registrations (injected by nothing).
    NetworkStore,
    NetworkService,
    NetworkGroupsService,
    NetworkScopeParents,
    NetworkMediaOwnerContributor,
    NetworkDataRightsContributor,
    // P100b · `NET-1`: the `network` broadcast audience, and the port `modules/event` runs network events on.
    NetworkBroadcastAudience,
    NetworkEventsProvider,
    { provide: NETWORK_EVENTS, useExisting: NetworkEventsProvider },
    NetworkAnalyticsProvider,
    { provide: NETWORK_ANALYTICS, useExisting: NetworkAnalyticsProvider },
    // P100h. A network's state, name and founder, for the public API's network-owned applications.
    NetworkApiOwnersProvider,
    { provide: NETWORK_API_OWNERS, useExisting: NetworkApiOwnersProvider },
    // P82 · `PAGE-1`.
    GroupBrandingService,
    GroupUpgradesService,
    SponsorStore,
    SponsorService,
    GroupEvents,
    GroupService,
    GroupViewerService,
    GroupApprovalService,
    GroupDuplicateService,
    GroupMembershipService,
    GroupActivityService,
    // The four registrations into other modules' registries, and the one
    // listener. Each is injected by nothing; see the header.
    GroupSearchContributor,
    // P83c. The second search seam: what a viewer is interested in (`SRCH-4`).
    GroupAffinityContributor,
    GroupMediaOwnerContributor,
    GroupDataRightsContributor,
    GroupQueueContributor,
    GroupEnforcementListener,
    // P43. The port `modules/event` depends on.
    GroupEventsProvider,
    { provide: GROUP_EVENTS, useExisting: GroupEventsProvider },
    // TASK-092f · `MON-2`: the group count a per-group organizer plan is billed at.
    OrganizerGroupsProvider,
    { provide: ORGANIZER_GROUPS, useExisting: OrganizerGroupsProvider },
    // TASK-217 · ADR-177: who holds a group's or a network's plan, for the subject guards and `/me/can`.
    OrganizerSubjectsProvider,
    { provide: ORGANIZER_SUBJECTS, useExisting: OrganizerSubjectsProvider },
    // P50 · GRP-4: discussions, statistics, reputation, and the registry other modules feed.
    GroupSignalRegistry,
    DiscussionStore,
    DiscussionService,
    DiscussionEnforcementListener,
    DiscussionDataRightsContributor,
    GroupInsightsStore,
    GroupStatisticsService,
    OrganizerReputationService,
    GroupOrganizerSignalContributor,
    // P88a · `NOT-1`: the `group` audience of organizer broadcasts.
    GroupBroadcastAudience,
    // P100e · `NET-1`: a saved segment's membership rules (`group`, `joined_within`).
    GroupSegmentRules,
  ],
  /*
   * P43's one. `modules/event` asks what state a group is in and who belongs to
   * it, and nothing else; see `group-events.port.ts`. Exported as a token, not
   * as `GroupService`, which would hand the event engine every write this
   * module can make.
   */
  exports: [
    GROUP_EVENTS,
    // P100b. The network half of the same question (`network-events.port.ts`).
    NETWORK_EVENTS,
    // P100c. Which network a group was in on a day, for `event`'s and `rsvp`'s analytics sources.
    NETWORK_ANALYTICS,
    // P100h. A network's state, name and founder, for `monetization/public-api` (q922).
    NETWORK_API_OWNERS,
    ORGANIZER_GROUPS,
    // TASK-217. Read by the group and network subject guards (`analytics`, `rsvp` too) and `/me/can`.
    ORGANIZER_SUBJECTS,
    // P50. `modules/event` and `modules/rsvp` register signals; `GroupJobsModule` runs the refreshes.
    GroupSignalRegistry,
    GroupStatisticsService,
    OrganizerReputationService,
  ],
})
export class GroupModule {}
