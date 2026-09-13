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
 * ## Plain `@Module`, not `forRoot`, and not `@Global()`
 *
 * **No `forRoot`** because there is no background work to split between
 * `api-core` and `api-worker`: no queue, no processor, no scheduler. The
 * approval queue is a `status` column read on demand, not a job. A `forRoot`
 * whose options object had no members would be ceremony.
 *
 * **Not `@Global()`** because nothing injects anything from here. Every arrow
 * points *outward* — this module registers into other modules' registries and
 * consumes their ports — which is the direction that needs no import line at
 * all. `EventModule`, `FeedModule` and P43's event engine will want a
 * `GroupService` eventually; the export list is where that will go, and it is
 * empty until somebody actually asks.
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

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminGroupsController } from './admin-groups.controller.js';
import { GroupActivityService } from './activity/group-activity.service.js';
import { GroupApprovalService } from './approval/group-approval.service.js';
import { GroupDuplicateService } from './approval/group-duplicate.service.js';
import { GroupQueueContributor } from './approval/group-queue.contributor.js';
import { GroupDataRightsContributor } from './group-data-rights.contributor.js';
import { GroupEvents } from './group.events.js';
import { GroupListingController } from './group-listing.controller.js';
import { GroupMembersController } from './group-members.controller.js';
import { GroupOrganizersController } from './group-organizers.controller.js';
import { GroupStore } from './group.store.js';
import { GroupViewerService } from './group-viewer.service.js';
import { GroupsController } from './groups.controller.js';
import { GroupMemberRow } from './entities/group-member.entity.js';
import { GroupQuestionRow } from './entities/group-question.entity.js';
import { GroupRow } from './entities/group.entity.js';
import { GroupService } from './listing/group.service.js';
import { GroupMediaOwnerContributor } from './media/group-media-owner.contributor.js';
import { GroupMembershipService } from './membership/group-membership.service.js';
import { GroupSearchContributor } from './search/group-search.contributor.js';
import { GroupEnforcementListener } from './trust/group-enforcement.listener.js';

@Module({
  imports: [TypeOrmModule.forFeature([GroupRow, GroupQuestionRow, GroupMemberRow])],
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
    GroupMembersController,
    GroupOrganizersController,
    AdminGroupsController,
  ],
  providers: [
    GroupStore,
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
    GroupMediaOwnerContributor,
    GroupDataRightsContributor,
    GroupQueueContributor,
    GroupEnforcementListener,
  ],
  /*
   * Nothing yet, and that is not an omission. P43's event engine needs "does
   * this group exist and may this person publish an event in it", which is a
   * `GroupService` question — it goes here when there is a caller, not before.
   */
  exports: [],
})
export class GroupModule {}
