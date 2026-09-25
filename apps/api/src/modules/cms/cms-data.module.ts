/**
 * The CMS's store and its `AUTH-6` contributor (P90 · `CMS-1`) — the half both
 * `api-core` and `api-worker` need.
 *
 * Split out of `CmsModule` along the deployables (the `DatingIndexModule`
 * arrangement): the erasure and export jobs run in `api-worker`, and a module
 * absent from that root is a module whose rows survive an erasure, silently —
 * but `CmsModule` imports `FeedModule` to register its homepage bands, and the
 * worker has no business constructing the masonry's controllers. So the worker
 * imports this, and `CmsModule` imports it too.
 */

import { Module } from '@nestjs/common';

import { CmsDataRightsContributor } from './cms-data-rights.contributor.js';
import { CmsStore } from './cms.store.js';

@Module({
  providers: [CmsStore, CmsDataRightsContributor],
  exports: [CmsStore],
})
export class CmsDataModule {}
