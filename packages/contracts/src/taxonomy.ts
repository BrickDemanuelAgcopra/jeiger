/**
 * Categories, topics, attributes and per-category feature eligibility
 * (`TAX-1`, `TAX-2`, `TAX-3`, `TAX-4`).
 *
 * Feature map §3 is four rows and this file is their vocabulary: the hierarchy
 * a business, group, event or product is filed under, the topics an event or
 * group is tagged with, the `categories → attribute_groups → attributes →
 * options` chain P21 builds its filter panel from, and the answer to "may a
 * business in *this* category take reservations?".
 *
 * Four choices are worth reading before the code.
 *
 * 1. **`kind` is on the category, not on four tables.** `TAX-1` asks for one
 *    hierarchy covering businesses, groups, events and products. Four tables
 *    would give four sets of slug rules, four tree walks and four admin
 *    consoles for one concept; one table with a discriminator gives a child
 *    that cannot change kind (the database enforces `kind = parent.kind`) and
 *    a `(parent_id, slug)` uniqueness that means what it says.
 *
 * 2. **A merged topic is not a deleted topic.** `TAX-2`'s merge tool has to
 *    preserve references, and the only way a reference survives is if the row
 *    it points at still exists. So a merge re-points `topic_assignments` and
 *    then marks the source `merged` with a `mergedIntoId`, and a stored id
 *    always resolves — through one hop when it has to. Deleting the source and
 *    hoping every writer had already moved is the version of this that loses
 *    data silently.
 *
 * 3. **`filterMapping` is the attribute's contract with search.** `TAX-3` says
 *    the attribute schema is "mapped to search filters", so the mapping is a
 *    column rather than a convention: P21 reads `field` and `kind` to build a
 *    query, and an attribute with no mapping is one the filter panel does not
 *    offer. Deriving the OpenSearch field from the attribute key would work
 *    right up to the first attribute that needs to be indexed under a name it
 *    does not have.
 *
 * 4. **`category_feature_eligibility` reads exactly like `geo_feature_rules`.**
 *    Same three semantics, same fail-closed posture, same "ships empty so the
 *    migration changes nothing". The dimension is the only difference: those
 *    rows name a place, these name a *category*, and PDD §6 puts them in
 *    different steps — step 2 is where the product has launched, step 3 is
 *    what kind of thing this is. See `evaluateCategoryEligibility`.
 */

import { z } from 'zod';
import { FeatureKeySchema, type FeatureKey } from './feature-keys.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Shared vocabulary
 * ---------------------------------------------------------------------------
 */

/**
 * What a taxonomy row can be, everywhere but topics.
 *
 * Feature map §3 asks for "disable" and nothing else, so there are two states
 * and not a workflow. `disabled` hides the row from every consumer surface
 * while leaving the rows that reference it intact — the same reason a merged
 * topic is not deleted.
 */
export const TAXONOMY_STATUSES = ['active', 'disabled'] as const;
export const TaxonomyStatusSchema = z.enum(TAXONOMY_STATUSES);
export type TaxonomyStatus = z.infer<typeof TaxonomyStatusSchema>;

/** URL segment for a category or topic: `coffee-shops`, `live-music`. */
export const TaxonomySlugSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9][a-z0-9-]*$/u, 'Expected a lower-case kebab-case slug');

/**
 * A stable machine name for an attribute, group, option or catalogue item.
 *
 * Snake case rather than kebab, and deliberately not a slug: a key is what
 * `filterMapping.field` and a seed reference are written against, while a slug
 * is what appears in a URL. Letting one column do both would mean renaming a
 * URL renamed a search field.
 */
export const TaxonomyKeySchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9_]*$/u, 'Expected a lower-case snake_case key');

/*
 * ---------------------------------------------------------------------------
 * Categories — TAX-1
 * ---------------------------------------------------------------------------
 */

/** The four things `TAX-1` files under one hierarchy. */
export const CATEGORY_KINDS = ['business', 'group', 'event', 'product'] as const;
export const CategoryKindSchema = z.enum(CATEGORY_KINDS);
export type CategoryKind = z.infer<typeof CategoryKindSchema>;

/**
 * The SEO block `TAX-1` asks for, beyond the slug.
 *
 * Every field optional: a category with no override inherits whatever the CMS
 * (P90) renders by default, and storing an empty title would make "unset" and
 * "deliberately blank" the same thing.
 */
export const CategorySeoSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    description: z.string().trim().min(1).max(320).optional(),
    keywords: z.array(z.string().trim().min(1).max(60)).max(25).optional(),
    /** Points crawlers at another URL where two categories overlap. */
    canonicalPath: z.string().trim().min(1).max(300).optional(),
  })
  .strict();
export type CategorySeo = z.infer<typeof CategorySeoSchema>;

/**
 * One `categories` row.
 *
 * `synonyms` is what P21 expands a query against — "bar" finding "pub" is a
 * row here rather than an OpenSearch synonym file, because an administrator
 * has to be able to add one without a reindex of the analyzer chain.
 */
export const CategorySchema = z
  .object({
    id: IdSchema,
    kind: CategoryKindSchema,
    /** `null` for a root. A child always shares its parent's `kind`. */
    parentId: IdSchema.nullable(),
    name: z.string().trim().min(1).max(120),
    slug: TaxonomySlugSchema,
    /** An icon name from the design system, not a URL. */
    icon: z.string().trim().min(1).max(80).nullable(),
    imageUrl: z.url().max(2000).nullable(),
    synonyms: z.array(z.string().trim().min(1).max(80)).max(50),
    seo: CategorySeoSchema,
    status: TaxonomyStatusSchema,
    /** Display order among siblings; ties break on `name`. */
    position: z.int().min(0),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Category = z.infer<typeof CategorySchema>;

/**
 * What an administrator sends to create a category.
 *
 * `kind` is absent when `parentId` is set — the child takes its parent's, and
 * accepting both would let a payload state a contradiction the database would
 * then have to reject. A root states its kind and has no parent.
 */
export const CategoryCreateSchema = z
  .object({
    kind: CategoryKindSchema.optional(),
    parentId: IdSchema.nullish(),
    name: z.string().trim().min(1).max(120),
    slug: TaxonomySlugSchema,
    icon: z.string().trim().min(1).max(80).nullish(),
    imageUrl: z.url().max(2000).nullish(),
    synonyms: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    seo: CategorySeoSchema.optional(),
    status: TaxonomyStatusSchema.optional(),
    position: z.int().min(0).optional(),
  })
  .strict()
  .refine((value) => (value.parentId == null) === (value.kind !== undefined), {
    message: 'State `kind` for a root category, or `parentId` for a child — never both or neither',
    path: ['kind'],
  });
export type CategoryCreate = z.infer<typeof CategoryCreateSchema>;

/**
 * What an administrator may change afterwards.
 *
 * Neither `kind` nor `parentId` is here, and that is the point: re-parenting a
 * category silently re-files every business under it and would let a subtree
 * end up under a different kind. Moving a category is a delete and a create,
 * which is a decision somebody makes deliberately.
 */
export const CategoryUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    slug: TaxonomySlugSchema.optional(),
    icon: z.string().trim().min(1).max(80).nullish(),
    imageUrl: z.url().max(2000).nullish(),
    synonyms: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    seo: CategorySeoSchema.optional(),
    status: TaxonomyStatusSchema.optional(),
    position: z.int().min(0).optional(),
  })
  .strict();
export type CategoryUpdate = z.infer<typeof CategoryUpdateSchema>;

/** A category with its children — what `GET /taxonomy/categories` returns. */
export interface CategoryNode extends Category {
  readonly children: readonly CategoryNode[];
}

/**
 * Build the tree from a flat list, parents before children.
 *
 * Here rather than in the API module because `apps/admin` renders the same
 * shape from the same flat response, and two implementations of "what is a
 * child of what" would eventually disagree about an orphan. A row whose parent
 * is missing from the list is dropped rather than promoted to a root: a
 * filtered list (one kind, active only) should not grow a fake root because
 * its parent was filtered out.
 */
export function buildCategoryTree(categories: readonly Category[]): CategoryNode[] {
  const nodes = new Map<string, Category & { children: CategoryNode[] }>();
  for (const category of categories) nodes.set(category.id, { ...category, children: [] });

  const roots: CategoryNode[] = [];
  for (const node of nodes.values()) {
    if (node.parentId === null) {
      roots.push(node);
      continue;
    }
    nodes.get(node.parentId)?.children.push(node);
  }

  const sort = (list: CategoryNode[]): void => {
    list.sort(
      (left, right) => left.position - right.position || left.name.localeCompare(right.name),
    );
    for (const child of list) sort(child.children as CategoryNode[]);
  };
  sort(roots);

  return roots;
}

/*
 * ---------------------------------------------------------------------------
 * Topics — TAX-2
 * ---------------------------------------------------------------------------
 */

/** A topic row's state. `merged` is what a merge leaves behind — see the header. */
export const TOPIC_STATUSES = ['active', 'disabled', 'merged'] as const;
export const TopicStatusSchema = z.enum(TOPIC_STATUSES);
export type TopicStatus = z.infer<typeof TopicStatusSchema>;

/**
 * What a topic can be attached to.
 *
 * Feature map §3 names two — "event max 5, group topics" — and the limits
 * differ per type, which is why the type is stored rather than inferred from
 * which table holds the id.
 */
export const TOPIC_ENTITY_TYPES = ['event', 'group'] as const;
export const TopicEntityTypeSchema = z.enum(TOPIC_ENTITY_TYPES);
export type TopicEntityType = z.infer<typeof TopicEntityTypeSchema>;

export const TopicSchema = z
  .object({
    id: IdSchema,
    name: z.string().trim().min(1).max(120),
    slug: TaxonomySlugSchema,
    description: z.string().trim().min(1).max(500).nullable(),
    status: TopicStatusSchema,
    /** Set only on a `merged` row; the topic that absorbed this one. */
    mergedIntoId: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict()
  .refine((value) => (value.status === 'merged') === (value.mergedIntoId !== null), {
    message: 'A merged topic names what it merged into, and only a merged topic does',
    path: ['mergedIntoId'],
  });
export type Topic = z.infer<typeof TopicSchema>;

export const TopicCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: TaxonomySlugSchema,
    description: z.string().trim().min(1).max(500).nullish(),
    status: z.enum(['active', 'disabled']).optional(),
  })
  .strict();
export type TopicCreate = z.infer<typeof TopicCreateSchema>;

export const TopicUpdateSchema = TopicCreateSchema.partial();
export type TopicUpdate = z.infer<typeof TopicUpdateSchema>;

/**
 * `POST /admin/topics/:id/merge` — fold this topic into another.
 *
 * The source is the path parameter and the target is the body, so the URL
 * names the row that stops existing as an independent thing. Merging a topic
 * into itself is refused here rather than discovered as a self-referential
 * `mergedIntoId` at read time.
 */
export const TopicMergeSchema = z
  .object({
    targetId: IdSchema,
    /** Recorded in `admin_audit`; a merge is not reversible by an undo button. */
    reason: z.string().trim().min(1).max(500).nullish(),
  })
  .strict();
export type TopicMerge = z.infer<typeof TopicMergeSchema>;

/** What a merge did, so the console can say it rather than imply it. */
export const TopicMergeResultSchema = z
  .object({
    source: TopicSchema,
    target: TopicSchema,
    /** References moved from source to target. */
    reassigned: z.int().min(0),
    /**
     * References dropped because the entity already carried the target.
     *
     * Not a failure: an event tagged with both topics needs one row after the
     * merge, and `UNIQUE (topic_id, entity_type, entity_id)` is what says so.
     */
    deduplicated: z.int().min(0),
  })
  .strict();
export type TopicMergeResult = z.infer<typeof TopicMergeResultSchema>;

/** One `topic_assignments` row — the reference a merge has to preserve. */
export const TopicAssignmentSchema = z
  .object({
    topicId: IdSchema,
    entityType: TopicEntityTypeSchema,
    entityId: IdSchema,
    position: z.int().min(0),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type TopicAssignment = z.infer<typeof TopicAssignmentSchema>;

/** A topic and how often it was attached inside the trending window. */
export const TrendingTopicSchema = z
  .object({ topic: TopicSchema, assignments: z.int().min(0) })
  .strict();
export type TrendingTopic = z.infer<typeof TrendingTopicSchema>;

/*
 * ---------------------------------------------------------------------------
 * Attributes — TAX-3
 * ---------------------------------------------------------------------------
 */

/**
 * How an attribute's value is shaped.
 *
 * Five types cover every family `TAX-3` lists: `boolean` for Wi-Fi and pets,
 * `single_select` for price level and tipping, `multi_select` for amenities,
 * services, payment methods, accessibility, parking, ambience and dietary,
 * `number` for a capacity, `text` for a free note. A sixth type would need a
 * sixth filter shape in P21, so the set is closed here.
 */
export const ATTRIBUTE_TYPES = [
  'boolean',
  'single_select',
  'multi_select',
  'number',
  'text',
] as const;
export const AttributeTypeSchema = z.enum(ATTRIBUTE_TYPES);
export type AttributeType = z.infer<typeof AttributeTypeSchema>;

/** How a filter on this attribute is executed. */
export const ATTRIBUTE_FILTER_KINDS = ['boolean', 'terms', 'range'] as const;
export const AttributeFilterKindSchema = z.enum(ATTRIBUTE_FILTER_KINDS);
export type AttributeFilterKind = z.infer<typeof AttributeFilterKindSchema>;

/** How a filter on this attribute is rendered. */
export const ATTRIBUTE_FILTER_CONTROLS = ['toggle', 'checkbox', 'radio', 'slider'] as const;
export const AttributeFilterControlSchema = z.enum(ATTRIBUTE_FILTER_CONTROLS);
export type AttributeFilterControl = z.infer<typeof AttributeFilterControlSchema>;

/**
 * `attributes.filter_mapping_json` — the attribute's contract with `search`.
 *
 * `field` is the indexed path P21 queries, stored rather than derived from the
 * attribute key: the moment one attribute has to be indexed under a name it
 * does not have, a derivation becomes a special case in the indexer. `null`
 * for an attribute the filter panel does not offer — a business displays it,
 * nobody searches on it.
 */
export const AttributeFilterMappingSchema = z
  .object({
    field: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .regex(/^[a-z0-9][a-z0-9_.]*$/u, 'Expected an index field path'),
    kind: AttributeFilterKindSchema,
    control: AttributeFilterControlSchema,
    /** Where the filter sits in the panel; ties break on the attribute's position. */
    position: z.int().min(0).default(0),
  })
  .strict();
export type AttributeFilterMapping = z.infer<typeof AttributeFilterMappingSchema>;

/** One of `TAX-3`'s families: amenities, parking, dietary… */
export const AttributeGroupSchema = z
  .object({
    id: IdSchema,
    key: TaxonomyKeySchema,
    label: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(500).nullable(),
    position: z.int().min(0),
    status: TaxonomyStatusSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type AttributeGroup = z.infer<typeof AttributeGroupSchema>;

export const AttributeSchema = z
  .object({
    id: IdSchema,
    groupId: IdSchema,
    key: TaxonomyKeySchema,
    label: z.string().trim().min(1).max(120),
    type: AttributeTypeSchema,
    filterMapping: AttributeFilterMappingSchema.nullable(),
    position: z.int().min(0),
    status: TaxonomyStatusSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Attribute = z.infer<typeof AttributeSchema>;

export const AttributeOptionSchema = z
  .object({
    id: IdSchema,
    attributeId: IdSchema,
    key: TaxonomyKeySchema,
    label: z.string().trim().min(1).max(120),
    position: z.int().min(0),
    status: TaxonomyStatusSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type AttributeOption = z.infer<typeof AttributeOptionSchema>;

export const AttributeGroupWriteSchema = z
  .object({
    key: TaxonomyKeySchema,
    label: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(500).nullish(),
    position: z.int().min(0).optional(),
    status: TaxonomyStatusSchema.optional(),
  })
  .strict();
export type AttributeGroupWrite = z.infer<typeof AttributeGroupWriteSchema>;

/**
 * Creating an attribute, with the one cross-field rule the table cannot state.
 *
 * A `range` filter on a `multi_select` and a `terms` filter on a `boolean` are
 * both nonsense P21 would discover at query time; refusing them here means the
 * console says so while the administrator is still looking at the form.
 */
const attributeWriteShape = z
  .object({
    groupId: IdSchema,
    key: TaxonomyKeySchema,
    label: z.string().trim().min(1).max(120),
    type: AttributeTypeSchema,
    filterMapping: AttributeFilterMappingSchema.nullish(),
    position: z.int().min(0).optional(),
    status: TaxonomyStatusSchema.optional(),
  })
  .strict();

const FILTER_KIND_MESSAGE = {
  message: 'The filter kind does not suit the attribute type',
  path: ['filterMapping', 'kind'],
};

export const AttributeWriteSchema = attributeWriteShape.refine(
  (value) => value.filterMapping == null || filterKindSuits(value.type, value.filterMapping.kind),
  FILTER_KIND_MESSAGE,
);
export type AttributeWrite = z.infer<typeof AttributeWriteSchema>;

/**
 * Editing an attribute — every field optional, and the cross-field rule applied
 * only when the payload states both halves of it.
 *
 * A patch that changes the mapping and leaves the type alone cannot be checked
 * here, because the schema does not know the stored type. `AttributeService`
 * re-checks the *merged* attribute, which is the only place both halves are
 * known — this catches the common case at the boundary and the service catches
 * the rest.
 */
export const AttributeUpdateSchema = attributeWriteShape
  .partial()
  .refine(
    (value) =>
      value.filterMapping == null ||
      value.type === undefined ||
      filterKindSuits(value.type, value.filterMapping.kind),
    FILTER_KIND_MESSAGE,
  );
export type AttributeUpdate = z.infer<typeof AttributeUpdateSchema>;

/** Which filter kinds an attribute type can be queried with. */
export function filterKindSuits(type: AttributeType, kind: AttributeFilterKind): boolean {
  switch (type) {
    case 'boolean':
      return kind === 'boolean';
    case 'single_select':
    case 'multi_select':
      return kind === 'terms';
    case 'number':
      return kind === 'range';
    // Free text is matched by the query, never by a filter clause.
    case 'text':
      return false;
  }
}

export const AttributeOptionWriteSchema = z
  .object({
    key: TaxonomyKeySchema,
    label: z.string().trim().min(1).max(120),
    position: z.int().min(0).optional(),
    status: TaxonomyStatusSchema.optional(),
  })
  .strict();
export type AttributeOptionWrite = z.infer<typeof AttributeOptionWriteSchema>;

/** An attribute with its options — how the group tree is served. */
export interface AttributeWithOptions extends Attribute {
  readonly options: readonly AttributeOption[];
}

/** A group with its attributes — what `GET /taxonomy/attributes` returns. */
export interface AttributeGroupWithAttributes extends AttributeGroup {
  readonly attributes: readonly AttributeWithOptions[];
}

/**
 * Which attributes one category is asked about — `TAX-3` per attribute
 * (TASK-291, PRD §12 q1499).
 *
 * `category_attribute_groups` says which *families* a category has; since
 * TASK-291 seeded Yelp's lists, one family holds answers for many kinds of
 * business (a barber's "Beard trim" and a plumber's "Drain" are both
 * Services), so `category_attributes` narrows an attribute to the categories
 * it belongs to. The rule, over the category **and its ancestors** (a leaf
 * inherits what its root was given):
 *
 * - a group applies when it is linked to any category on the path;
 * - inside an applying group, an attribute **with no** `category_attributes`
 *   rows applies everywhere the group does — every attribute an administrator
 *   created before the table existed keeps working;
 * - an attribute **with** rows applies only where one of them is on the path.
 */
export interface AttributeCategoryScope {
  /** The category and every ancestor, in any order. Empty for an unknown category. */
  readonly categoryPath: readonly string[];
  /** The groups linked to any category on the path. */
  readonly groupIds: readonly string[];
  /** Every `category_attributes` row of an attribute in those groups, wherever it points. */
  readonly attributeLinks: readonly {
    readonly attributeId: string;
    readonly categoryId: string;
  }[];
}

/** Whether one attribute is asked of the category the scope was built for. */
export function attributeAppliesToCategory(
  attributeId: string,
  scope: AttributeCategoryScope,
): boolean {
  let scoped = false;
  for (const link of scope.attributeLinks) {
    if (link.attributeId !== attributeId) continue;
    if (scope.categoryPath.includes(link.categoryId)) return true;
    scoped = true;
  }
  return !scoped;
}

/**
 * The attribute tree narrowed to one category, by {@link attributeAppliesToCategory}.
 *
 * A group outside `groupIds` goes; a group every one of whose attributes was
 * scoped away goes too (a heading with nothing under it); a group that had no
 * attributes to begin with stays, as it did before attributes were scoped.
 */
export function scopeAttributeTree(
  tree: readonly AttributeGroupWithAttributes[],
  scope: AttributeCategoryScope,
): AttributeGroupWithAttributes[] {
  const groupIds = new Set(scope.groupIds);
  const path = new Set(scope.categoryPath);
  const linksOf = new Map<string, string[]>();
  for (const link of scope.attributeLinks) {
    const links = linksOf.get(link.attributeId);
    if (links === undefined) linksOf.set(link.attributeId, [link.categoryId]);
    else links.push(link.categoryId);
  }
  const applies = (attributeId: string): boolean => {
    const links = linksOf.get(attributeId);
    return links === undefined || links.some((categoryId) => path.has(categoryId));
  };

  const scoped: AttributeGroupWithAttributes[] = [];
  for (const group of tree) {
    if (!groupIds.has(group.id)) continue;
    const attributes = group.attributes.filter((attribute) => applies(attribute.id));
    if (group.attributes.length > 0 && attributes.length === 0) continue;
    scoped.push({ ...group, attributes });
  }
  return scoped;
}

/**
 * The eleven families `TAX-3` names, in the order it names them.
 *
 * Seeded as `attribute_groups` rows because the requirement enumerates them.
 * Since TASK-291 their attributes and options are seeded too, from Yelp's
 * published lists (`docs/research/yelp-attributes.md`, PRD §12 q1499), by
 * `insertYelpAttributeDefaults`; an administrator edits them through
 * `/admin/attribute-groups`.
 */
export const ATTRIBUTE_GROUP_SEED = [
  { key: 'amenities', label: 'Amenities' },
  { key: 'services', label: 'Services' },
  { key: 'payment_methods', label: 'Payment methods' },
  { key: 'accessibility', label: 'Accessibility' },
  { key: 'parking', label: 'Parking' },
  { key: 'wifi', label: 'Wi-Fi' },
  { key: 'pets', label: 'Pets' },
  { key: 'tipping', label: 'Tipping' },
  { key: 'ambience', label: 'Ambience' },
  { key: 'dietary', label: 'Dietary' },
  { key: 'price_level', label: 'Price level' },
] as const satisfies readonly { key: string; label: string }[];

export type AttributeGroupSeedKey = (typeof ATTRIBUTE_GROUP_SEED)[number]['key'];

/*
 * ---------------------------------------------------------------------------
 * Per-category feature eligibility — TAX-4, PDD §6 step 3
 * ---------------------------------------------------------------------------
 */

/**
 * The capabilities a category can gate.
 *
 * `TAX-4` names five — "RAQ, reservations, portfolio, receptionist, venue" —
 * and each is already a catalogued `FeatureKey`, so this is a *narrowing* of
 * `FEATURE_KEYS` rather than a second list. A rule naming any other key is
 * refused at the boundary: a category has an opinion about what kind of
 * business it is, not about whether somebody's plan includes unlimited likes.
 */
export const CATEGORY_ELIGIBILITY_KEYS = [
  'raq',
  'reservations',
  'portfolio',
  'receptionist',
  'venue.book',
] as const satisfies readonly FeatureKey[];

export const CategoryEligibilityKeySchema = z.enum(CATEGORY_ELIGIBILITY_KEYS);
export type CategoryEligibilityKey = z.infer<typeof CategoryEligibilityKeySchema>;

export function isCategoryEligibilityKey(key: FeatureKey): key is CategoryEligibilityKey {
  return (CATEGORY_ELIGIBILITY_KEYS as readonly string[]).includes(key);
}

/** One `category_feature_eligibility` row. */
export const CategoryFeatureEligibilitySchema = z
  .object({
    id: IdSchema,
    categoryId: IdSchema,
    featureKey: FeatureKeySchema,
    enabled: z.boolean(),
    note: z.string().trim().min(1).max(500).nullable(),
    updatedBy: IdSchema.nullable(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type CategoryFeatureEligibility = z.infer<typeof CategoryFeatureEligibilitySchema>;

export const CategoryFeatureEligibilityInputSchema = z
  .object({
    categoryId: IdSchema,
    featureKey: CategoryEligibilityKeySchema,
    enabled: z.boolean(),
    note: z.string().trim().min(1).max(500).nullish(),
  })
  .strict();
export type CategoryFeatureEligibilityInput = z.infer<typeof CategoryFeatureEligibilityInputSchema>;

/** The engine's answer; `ruleId` and `categoryId` name the row that decided. */
export interface CategoryEligibilityDecision {
  readonly eligible: boolean;
  readonly ruleId?: string;
  readonly categoryId?: string;
}

const ELIGIBLE: CategoryEligibilityDecision = Object.freeze({ eligible: true });

/**
 * May a thing filed under this category reach this capability?
 *
 * `path` is one category and every ancestor, **broadest first** — the same
 * shape `evaluateGeoFeatureRules` takes, and the same three semantics:
 *
 * 1. **No rule for the key means eligible.** The table ships empty, so the
 *    migration that created it changes nothing and every `@Requires('raq')`
 *    behaves exactly as it did before P16.
 *
 * 2. **The most specific category on the path wins.** `false` on *Food & Drink*
 *    and `true` on *Restaurants* reads as "not for food businesses except
 *    restaurants", off two rows an operator can see.
 *
 * 3. **Where a key has any `true` rule it is an allow-list.** "Reservations are
 *    for these four category trees" is four rows rather than two hundred
 *    exclusions, and a category outside all of them is refused.
 *
 * And the posture: **an empty path is refused** whenever the key has any rule.
 * A request whose category the server could not establish is precisely the one
 * a capability restriction exists to stop, and `ModeEligibilityRegistry` turns
 * an unanswerable hook into a denial for the same reason.
 *
 * A caller filed under several categories evaluates several paths and is
 * eligible if **any** of them is — holding one qualifying category is enough,
 * the reading PDD §6 step 5 already takes for gating permissions. That OR is
 * the hook's, not this function's, so the semantics above stay one path wide
 * and testable.
 */
export function evaluateCategoryEligibility(
  rules: readonly CategoryFeatureEligibility[],
  featureKey: FeatureKey,
  path: readonly { readonly id: string }[],
): CategoryEligibilityDecision {
  const relevant = rules.filter((rule) => rule.featureKey === featureKey);
  if (relevant.length === 0) return ELIGIBLE;

  // Semantics 2 — narrowest first, so a subcategory overrides its parent.
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const node = path[index];
    if (node === undefined) continue;

    const rule = relevant.find((candidate) => candidate.categoryId === node.id);
    if (rule === undefined) continue;

    return { eligible: rule.enabled, ruleId: rule.id, categoryId: rule.categoryId };
  }

  // Semantics 3, and the fail-closed posture falls out of it: a caller with no
  // category matches no `enabled` rule.
  if (relevant.some((rule) => rule.enabled)) return { eligible: false };

  // Only exclusions exist for this key. A caller outside all of them is
  // eligible; a caller with no category at all is not, because the category it
  // would have had may well be one of the excluded ones.
  return path.length === 0 ? { eligible: false } : ELIGIBLE;
}

/** Does any rule name this key? What the hook asks before resolving a path. */
export function categoryEligibilityGoverns(
  rules: readonly CategoryFeatureEligibility[],
  featureKey: FeatureKey,
): boolean {
  return rules.some((rule) => rule.featureKey === featureKey);
}
