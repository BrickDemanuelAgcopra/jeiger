/**
 * The names this module writes into `admin_audit`, Redis and the event bus.
 *
 * In one file for the reason `geo.constants.ts` gives: an audit action typed as
 * a string literal at the call site is a string that gets misspelt once and
 * silently splits an audit trail in two.
 */

/** Dotted verbs, as `AuditService.record` takes them. */
export const TAXONOMY_AUDIT_ACTIONS = {
  categoryCreate: 'taxonomy.category.create',
  categoryUpdate: 'taxonomy.category.update',
  categoryDelete: 'taxonomy.category.delete',
  categoryGroupsSet: 'taxonomy.category.attribute_groups.set',
  topicCreate: 'taxonomy.topic.create',
  topicUpdate: 'taxonomy.topic.update',
  topicMerge: 'taxonomy.topic.merge',
  attributeGroupCreate: 'taxonomy.attribute_group.create',
  attributeGroupUpdate: 'taxonomy.attribute_group.update',
  attributeGroupDelete: 'taxonomy.attribute_group.delete',
  attributeCreate: 'taxonomy.attribute.create',
  attributeUpdate: 'taxonomy.attribute.update',
  attributeDelete: 'taxonomy.attribute.delete',
  attributeOptionCreate: 'taxonomy.attribute_option.create',
  attributeOptionUpdate: 'taxonomy.attribute_option.update',
  attributeOptionDelete: 'taxonomy.attribute_option.delete',
  eligibilityUpsert: 'taxonomy.category_eligibility.upsert',
  eligibilityDelete: 'taxonomy.category_eligibility.delete',
  catalogItemCreate: 'taxonomy.catalog_item.create',
  catalogItemUpdate: 'taxonomy.catalog_item.update',
  catalogItemDelete: 'taxonomy.catalog_item.delete',
  venueTypeCreate: 'taxonomy.venue_type.create',
  venueTypeUpdate: 'taxonomy.venue_type.update',
} as const;

/**
 * `admin_audit.entity_type` and `taxonomy.updated`'s `subject.type`, deliberately
 * the same strings.
 *
 * A consumer reading the event and an auditor reading the log are asking the
 * same question — "what moved?" — and two vocabularies for it is how a
 * reindexer ends up subscribing to a name nobody publishes.
 */
export const TAXONOMY_ENTITY_TYPES = {
  category: 'category',
  topic: 'topic',
  attributeGroup: 'attribute_group',
  attribute: 'attribute',
  attributeOption: 'attribute_option',
  categoryEligibility: 'category_feature_eligibility',
  catalogItem: 'catalog_item',
  venueType: 'venue_type',
} as const;

export type TaxonomyEntityType = (typeof TAXONOMY_ENTITY_TYPES)[keyof typeof TAXONOMY_ENTITY_TYPES];

/**
 * The whole `category_feature_eligibility` table as one cache entry.
 *
 * There are a handful of these rows — capability decisions, not data — and
 * every evaluation needs all of them for a key. One `GET` answers every
 * question; a write is one `DEL`. The `GEO_RULES_CACHE_KEY` arrangement, for
 * the same reasons.
 */
export const CATEGORY_ELIGIBILITY_CACHE_KEY = 'taxonomy:category_eligibility';

/**
 * Long, because the cache is invalidated on write rather than expired into
 * correctness. The TTL is the backstop for a `DEL` that never landed, not the
 * mechanism.
 */
export const CATEGORY_ELIGIBILITY_CACHE_TTL_SECONDS = 3600;

/** The ancestor path of one category, cached for the same reason and shorter. */
export const CATEGORY_PATH_CACHE_PREFIX = 'taxonomy:category_path:';
export const CATEGORY_PATH_CACHE_TTL_SECONDS = 600;

/**
 * How deep the hierarchy may go — the same bound the database trigger enforces.
 *
 * A constant rather than a config row, like `GEO_SRID`: it is a guard against a
 * corrupted chain rather than a product rule, and a setting that could be
 * raised to 10,000 would only make the failure slower.
 */
export const MAX_CATEGORY_DEPTH = 20;
