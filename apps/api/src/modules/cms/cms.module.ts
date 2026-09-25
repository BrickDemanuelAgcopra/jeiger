/**
 * `modules/cms` — PDD §4's "Homepage/masonry rules, landing pages, legal,
 * navigation, localization" (P90 · `CMS-1`; feature map §35; ADR-116).
 *
 * | Piece | Where |
 * |---|---|
 * | Public reads: pages, legal, menus, announcements, SEO | `CmsController` (`/cms/*`) |
 * | An account's legal standing and acceptances | `MeLegalController` (`/me/legal`) |
 * | The console: drafts, publish, revisions, acceptance counts | `AdminCmsController` (`/admin/cms/*`) |
 * | The home page's bands | `CmsFeedSectionsProvider` → `FeedSectionRegistry` |
 * | `cms` media ownership | `CmsMediaOwnerContributor` → `MediaOwnerRegistry` |
 * | The store and the erasure/export contributor | `CmsDataModule` (also in `api-worker`) |
 * | The revalidation push | `CmsJobsModule` (`api-worker` only) |
 *
 * ## What it needs from elsewhere
 *
 * | Port | Why | From |
 * |---|---|---|
 * | `FeedSectionRegistry` | register the bands | `FeedModule` (exported, not global) |
 * | `MEDIA_CARDS`, `MediaOwnerRegistry` | a band's image as a URL; who may upload `cms` media | `@Global()` `ContentModule` |
 * | `EntitlementResolver.planIdsOf` | a menu item gated on a plan | `@Global()` `EntitlementModule` |
 * | `FlagsService.evaluateAll` | a menu item gated on a flag | `@Global()` `FlagsModule` |
 * | `RbacService`, `ConfigStore`, `AuditService` | who may edit; default language; the audit row | `@Global()` |
 * | `QueueService`, `EventBusPublisher` | announce after commit | `@Global()` infra |
 *
 * It reads no other module's table, and no module reads its tables: a surface
 * reads the CMS over HTTP, and the home feed through the registry.
 */

import { Module } from '@nestjs/common';

import { FeedModule } from '../feed/feed.module.js';
import { AdminCmsController } from './admin-cms.controller.js';
import { CmsAnnouncer } from './cms.announcer.js';
import { CmsController } from './cms.controller.js';
import { CmsDataModule } from './cms-data.module.js';
import { CmsDocumentService } from './cms-document.service.js';
import { CmsFeedSectionsProvider } from './cms-feed-sections.provider.js';
import { CmsMediaOwnerContributor } from './cms-media-owner.contributor.js';
import { CmsReadService } from './cms-read.service.js';
import { LegalAcceptanceService } from './legal-acceptance.service.js';
import { MeLegalController } from './me-legal.controller.js';

@Module({
  imports: [FeedModule, CmsDataModule],
  controllers: [CmsController, MeLegalController, AdminCmsController],
  providers: [
    CmsAnnouncer,
    CmsDocumentService,
    CmsReadService,
    LegalAcceptanceService,
    CmsFeedSectionsProvider,
    CmsMediaOwnerContributor,
  ],
})
export class CmsModule {}
