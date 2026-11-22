/**
 * `modules/taxonomy` — categories, topics, attributes, per-category feature
 * eligibility and the content catalogs (`TAX-1`..`TAX-4`; PDD §4 `taxonomy`;
 * feature map §3, §35).
 *
 * ## What it exports, and what it deliberately does not
 *
 * Four services: `CategoryService` (the hierarchy, the ancestor path, the
 * attribute-group edge), `TopicService` (limits, assignment, trending, the
 * merge), `AttributeService` (the `TAX-3` chain) and `CatalogService` (the nine
 * curated lists).
 *
 * It does **not** export `CategoryStore` or `CategoryEligibilityService`. A
 * module that could reach the store would write `categories` from outside this
 * folder; a module that could read `category_feature_eligibility` would end up
 * branching on a category inside itself, which is the shape CLAUDE.md's
 * absolute prohibitions forbid. Those rows answer one question and they answer
 * it through `can()`.
 *
 * `@Global()`, for the reason `ConfigModule`, `FlagsModule` and `GeoModule`
 * are: from P19 onward every module that files something needs a `category_id`
 * or a topic, and the alternative is twenty identical import lines expressing
 * nothing.
 *
 * ## It is not `forRoot({processors})`, unlike geo and notification
 *
 * There is no queue here and no worker half. Every write is a request an
 * administrator made and every read is synchronous; the one asynchronous thing
 * is the `taxonomy.updated` publish, which is fire-and-forget in both
 * deployables. `ApiWorkerModule` imports the same module for the same reason it
 * imports `ConfigModule` — the erasure and export jobs resolve services that
 * reach it.
 */

import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import {
  AdminAttributeItemsController,
  AdminAttributeOptionsController,
  AdminAttributesController,
} from './attributes/admin-attributes.controller.js';
import { AttributeService } from './attributes/attribute.service.js';
import { AdminCatalogsController } from './catalogs/admin-catalogs.controller.js';
import { CatalogService } from './catalogs/catalog.service.js';
import { AdminCategoriesController } from './categories/admin-categories.controller.js';
import { CategoryService } from './categories/category.service.js';
import { CategoryStore } from './categories/category.store.js';
import { AdminCategoryEligibilityController } from './eligibility/admin-category-eligibility.controller.js';
import { CategoryEligibilityHook } from './eligibility/category-eligibility.hook.js';
import { CategoryEligibilityService } from './eligibility/category-eligibility.service.js';
import { AttributeGroupRow } from './entities/attribute-group.entity.js';
import { AttributeOptionRow } from './entities/attribute-option.entity.js';
import { AttributeRow } from './entities/attribute.entity.js';
import { CatalogItemRow } from './entities/catalog-item.entity.js';
import { CategoryAttributeGroupRow } from './entities/category-attribute-group.entity.js';
import { CategoryFeatureEligibilityRow } from './entities/category-feature-eligibility.entity.js';
import { CategoryRow } from './entities/category.entity.js';
import { TopicAssignmentRow } from './entities/topic-assignment.entity.js';
import { TopicRow } from './entities/topic.entity.js';
import { TaxonomyController } from './taxonomy.controller.js';
import { TaxonomyEvents } from './taxonomy.events.js';
import { AdminTopicsController } from './topics/admin-topics.controller.js';
import { TopicService } from './topics/topic.service.js';
import { TaxonomyStagingSeedContributor } from './staging-seed.contributor.js';
import { AdminVenueTypesController } from './venue-types/admin-venue-types.controller.js';
import { VenueTypeRow } from './venue-types/venue-type.entity.js';
import { VenueTypeService } from './venue-types/venue-type.service.js';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      CategoryRow,
      TopicRow,
      TopicAssignmentRow,
      AttributeGroupRow,
      AttributeRow,
      AttributeOptionRow,
      CategoryAttributeGroupRow,
      CategoryFeatureEligibilityRow,
      CatalogItemRow,
      VenueTypeRow,
    ]),
  ],
  controllers: [
    TaxonomyController,
    AdminCategoriesController,
    AdminTopicsController,
    AdminAttributesController,
    AdminAttributeItemsController,
    AdminAttributeOptionsController,
    AdminCategoryEligibilityController,
    AdminCatalogsController,
    AdminVenueTypesController,
  ],
  providers: [
    CategoryStore,
    CategoryService,
    TopicService,
    AttributeService,
    CatalogService,
    CategoryEligibilityService,
    VenueTypeService,
    // Registers itself into `ModeEligibilityRegistry` in its own
    // `onModuleInit` — the contributor pattern, so `can()` never imports this
    // module.
    CategoryEligibilityHook,
    TaxonomyEvents,
    // Registers itself into `StagingSeedRegistry` — the same contributor pattern,
    // so `db:seed:staging` never learns this module's tables (P41 · TASK-041a).
    TaxonomyStagingSeedContributor,
  ],
  exports: [CategoryService, TopicService, AttributeService, CatalogService, VenueTypeService],
})
export class TaxonomyModule {}
