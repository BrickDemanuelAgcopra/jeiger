/**
 * Collections, Wishlist and saves (`COL-1`, feature map §18).
 *
 * Four vocabularies and the shapes built from them. Everything here is closed —
 * an entity type, a kind, a visibility and a collaborator role are all things a
 * migration writes a `CHECK` from, so an open string would let a payload invent
 * a value the database would then have to hold.
 *
 * Two decisions are worth reading before the code.
 *
 * **The two defaults are a `kind`, not two names.** Feature map §18 row 1 says
 * `Save business/product/event, default "Want to go" & Wishlist collections`,
 * and `COL-2` then lets somebody gift from a *shared Wishlist* — so "which one
 * is the Wishlist" has to survive the owner renaming it. A `kind` column with
 * `UNIQUE (user_id, kind) WHERE kind <> 'custom'` is what makes that true, and
 * it is also what makes creating the defaults on registration safe to redeliver.
 * `DEFAULT_COLLECTION_NAMES` is the copy those rows ship with; it is a starting
 * label, not an identity.
 *
 * **Three visibilities, because §18 asks for two things that are not the same.**
 * The row says `public/private, share, follow`. A share link that only works for
 * a *public* collection is not a share link — it is a URL — and a collection
 * that is discoverable the moment it is shareable is a privacy surprise. So
 * `unlisted` sits between them: reachable by anyone holding the link, absent
 * from every listing and unfollowable. `private` is the owner and the
 * collaborators; `public` is listed, followable, and what an editorial slot may
 * point at.
 */

import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/**
 * What may be saved into a collection.
 *
 * The three the P22 prompt names — `collection_items(entity_type business |
 * product | event, entity_id)` — and feature map §18 row 1 names the same
 * three. Deliberately narrower than `REVIEW_ENTITY_TYPES`: a group is something
 * you join, not something you save for later, and no document asks for it.
 *
 * Each type is claimed by the module that owns the entity, through
 * `ContentSubjectRegistry` in `apps/api`. A type nobody has claimed refuses
 * every save, which is what stops a collection from holding an id whose
 * visibility nothing can answer for.
 */
export const COLLECTION_ENTITY_TYPES = ['business', 'product', 'event'] as const;
export const CollectionEntityTypeSchema = z.enum(COLLECTION_ENTITY_TYPES);
export type CollectionEntityType = z.infer<typeof CollectionEntityTypeSchema>;

export function isCollectionEntityType(value: string): value is CollectionEntityType {
  return (COLLECTION_ENTITY_TYPES as readonly string[]).includes(value);
}

/**
 * Which of the three a collection is.
 *
 * `custom` is every collection a person made; the other two are the automatic
 * ones each account gets exactly one of.
 */
export const COLLECTION_KINDS = ['want_to_go', 'wishlist', 'custom'] as const;
export const CollectionKindSchema = z.enum(COLLECTION_KINDS);
export type CollectionKind = z.infer<typeof CollectionKindSchema>;

/** The two an account is created with. */
export const DEFAULT_COLLECTION_KINDS = ['want_to_go', 'wishlist'] as const;
export type DefaultCollectionKind = (typeof DEFAULT_COLLECTION_KINDS)[number];

/**
 * The label each default ships with, verbatim from feature map §18.
 *
 * A starting label and not an identity: the owner may rename either, and
 * `COL-2`'s "Gift this from a shared Wishlist" still finds the right one
 * because it looks the `kind` up.
 */
export const DEFAULT_COLLECTION_NAMES: Readonly<Record<DefaultCollectionKind, string>> = {
  want_to_go: 'Want to go',
  wishlist: 'Wishlist',
};

/** Who can reach a collection. See the header for why there are three. */
export const COLLECTION_VISIBILITIES = ['private', 'unlisted', 'public'] as const;
export const CollectionVisibilitySchema = z.enum(COLLECTION_VISIBILITIES);
export type CollectionVisibility = z.infer<typeof CollectionVisibilitySchema>;

/** The two that a share link may reach. `private` is the owner and collaborators. */
export const SHAREABLE_VISIBILITIES: readonly CollectionVisibility[] = ['unlisted', 'public'];

/** The one that appears in a listing, may be followed, and may be pinned editorially. */
export const LISTED_VISIBILITIES: readonly CollectionVisibility[] = ['public'];

/**
 * How a person is related to one collection, as the API answers it.
 *
 * `viewer` is anyone who can see it and is neither of the other two — including
 * a logged-out visitor holding an `unlisted` link. The client renders its
 * affordances from this rather than re-deriving them, so the API and the UI
 * cannot disagree about who may add an item.
 *
 * **This is the only role vocabulary, and there is deliberately no stored
 * `role` column.** Feature map §18 names two operations — "collaborative
 * (invite/remove)" — and no rungs. A collaborator adds, annotates and removes
 * **items**; the collection itself, its name, its visibility, its collaborator
 * list and its existence, stays the owner's, and the owner is
 * `collections.owner_id` rather than a row in the collaborator table. A stored
 * role would be a column with one legal value today and a co-owner nobody asked
 * for tomorrow — a person who could hand somebody else's collection away.
 */
export const COLLECTION_RELATIONS = ['owner', 'collaborator', 'viewer'] as const;
export const CollectionRelationSchema = z.enum(COLLECTION_RELATIONS);
export type CollectionRelation = z.infer<typeof CollectionRelationSchema>;

/**
 * An invitation's state — feature map §18's "invite/remove".
 *
 * `pending` until the invitee answers, and the row is kept after either answer
 * so a second invitation to somebody who declined is visible rather than silent.
 */
export const COLLECTION_INVITE_STATUSES = ['pending', 'accepted', 'declined', 'revoked'] as const;
export const CollectionInviteStatusSchema = z.enum(COLLECTION_INVITE_STATUSES);
export type CollectionInviteStatus = z.infer<typeof CollectionInviteStatusSchema>;

/**
 * Editorial placement — feature map §18 row 3, "Featured/city collections,
 * Explore Weekly".
 *
 * The Super Admin column gives that row "Editorial CMS, geo mgmt,
 * recommendation engine". P22 ships the first two: a slot is a curator pinning
 * a public collection, optionally to a place. The recommendation engine is P83.
 *
 * `city` carries a `location_id`; `featured` and `explore_weekly` may, and a
 * slot with no location is global.
 */
export const COLLECTION_EDITORIAL_KINDS = ['featured', 'city', 'explore_weekly'] as const;
export const CollectionEditorialKindSchema = z.enum(COLLECTION_EDITORIAL_KINDS);
export type CollectionEditorialKind = z.infer<typeof CollectionEditorialKindSchema>;

/*
 * ---------------------------------------------------------------------------
 * Shapes
 * ---------------------------------------------------------------------------
 */

/** One saved thing, before it is a row. */
export const CollectionEntityRefSchema = z
  .object({
    entityType: CollectionEntityTypeSchema,
    entityId: IdSchema,
  })
  .strict();
export type CollectionEntityRef = z.infer<typeof CollectionEntityRefSchema>;

/**
 * Bounds on the free text, which are **not** the product limits.
 *
 * `collection.name_max_length` and `collection.note_max_length` are config rows
 * an administrator sets; these are the absolute ceilings a payload may not
 * exceed whatever the configuration says, so a misconfigured row cannot become
 * a way to write a megabyte into a column. The same split `review.max_length`
 * and `REVIEW_TEXT_CEILING` make.
 */
export const COLLECTION_NAME_CEILING = 200;
export const COLLECTION_DESCRIPTION_CEILING = 2_000;
export const COLLECTION_NOTE_CEILING = 2_000;

export const CollectionSchema = z
  .object({
    id: IdSchema,
    ownerId: IdSchema,
    kind: CollectionKindSchema,
    name: z.string().trim().min(1).max(COLLECTION_NAME_CEILING),
    description: z.string().trim().max(COLLECTION_DESCRIPTION_CEILING).nullable(),
    visibility: CollectionVisibilitySchema,
    /**
     * The share link's opaque half, present only while the collection is
     * shareable.
     *
     * Regenerated when the owner revokes a link, which is the only way to take
     * a shared collection back from somebody who has the URL — and null on a
     * `private` collection, so revoking is "make it private".
     */
    shareSlug: z.string().min(8).max(64).nullable(),
    itemCount: z.int().nonnegative(),
    followerCount: z.int().nonnegative(),
    collaboratorCount: z.int().nonnegative(),
    /** What the *asking* principal may do. Absent from an anonymous read of a listing. */
    relation: CollectionRelationSchema.optional(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Collection = z.infer<typeof CollectionSchema>;

/**
 * Creating one.
 *
 * No `kind`: every collection a person creates is `custom`. The two defaults
 * are made by the platform, and letting a payload claim `wishlist` would mean a
 * second Wishlist that `COL-2` could not choose between.
 */
export const CollectionCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(COLLECTION_NAME_CEILING),
    description: z.string().trim().max(COLLECTION_DESCRIPTION_CEILING).nullish(),
    visibility: CollectionVisibilitySchema.optional(),
  })
  .strict();
export type CollectionCreate = z.infer<typeof CollectionCreateSchema>;

/**
 * Editing one.
 *
 * `kind` is absent for the reason it is absent from the create, and the two
 * defaults are editable in every other respect — feature map §18 gives
 * "Create/rename/describe collections" to the Consumer with no exception for
 * them.
 */
export const CollectionUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(COLLECTION_NAME_CEILING).optional(),
    description: z.string().trim().max(COLLECTION_DESCRIPTION_CEILING).nullish(),
    visibility: CollectionVisibilitySchema.optional(),
  })
  .strict();
export type CollectionUpdate = z.infer<typeof CollectionUpdateSchema>;

/** One entry. `note` is feature map §18's "notes". */
export const CollectionItemSchema = z
  .object({
    id: IdSchema,
    collectionId: IdSchema,
    entityType: CollectionEntityTypeSchema,
    entityId: IdSchema,
    note: z.string().trim().max(COLLECTION_NOTE_CEILING).nullable(),
    /** Who put it there — a collaborative collection shows this. */
    addedBy: IdSchema,
    position: z.int().nonnegative(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
    /** TASK-294: the combination a product entry names ("Navy / M"); absent for none. */
    variantId: IdSchema.nullable().optional(),
    variantLabel: z.string().nullable().optional(),
  })
  .strict();
export type CollectionItem = z.infer<typeof CollectionItemSchema>;

export const CollectionItemAddSchema = CollectionEntityRefSchema.extend({
  note: z.string().trim().max(COLLECTION_NOTE_CEILING).nullish(),
}).strict();
export type CollectionItemAdd = z.infer<typeof CollectionItemAddSchema>;

export const CollectionItemUpdateSchema = z
  .object({
    note: z.string().trim().max(COLLECTION_NOTE_CEILING).nullish(),
    position: z.int().nonnegative().optional(),
  })
  .strict();
export type CollectionItemUpdate = z.infer<typeof CollectionItemUpdateSchema>;

/**
 * Inviting somebody to collaborate.
 *
 * By account id and not by address: an invitation to an email would be a second
 * invitation system beside `CS-4`'s signed participant tokens, and §18 asks for
 * "invite/remove" on a collection rather than for a public form. The invitee is
 * notified through `reviews_content.collection_invite`.
 */
export const CollectionInviteSchema = z
  .object({
    userId: IdSchema,
  })
  .strict();
export type CollectionInvite = z.infer<typeof CollectionInviteSchema>;

export const CollectionCollaboratorSchema = z
  .object({
    collectionId: IdSchema,
    userId: IdSchema,
    status: CollectionInviteStatusSchema,
    invitedBy: IdSchema,
    invitedAt: IsoDateTimeSchema,
    respondedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type CollectionCollaborator = z.infer<typeof CollectionCollaboratorSchema>;

/**
 * Reporting a collection — feature map §18's "moderation" column.
 *
 * `reason` is a `report_reasons` catalogue key and is deliberately not an enum,
 * for the reason `media_reports.reason` records: P16 shipped that catalogue
 * empty because no document names a single reason, so a closed union here would
 * refuse every report until an administrator wrote the list.
 */
export const CollectionReportSchema = z
  .object({
    reason: z.string().trim().min(1).max(100),
    detail: z.string().trim().max(2_000).nullish(),
  })
  .strict();
export type CollectionReport = z.infer<typeof CollectionReportSchema>;

/** One editorial slot. See {@link COLLECTION_EDITORIAL_KINDS}. */
export const CollectionEditorialSlotSchema = z
  .object({
    id: IdSchema,
    kind: CollectionEditorialKindSchema,
    collectionId: IdSchema,
    /** A `locations` row; null is a global slot. */
    locationId: IdSchema.nullable(),
    position: z.int().nonnegative(),
    /** Why it was pinned. Required on write — an editorial decision with no reason is one nobody can review. */
    reason: z.string().trim().min(1).max(500),
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type CollectionEditorialSlot = z.infer<typeof CollectionEditorialSlotSchema>;

export const CollectionEditorialSlotCreateSchema = z
  .object({
    kind: CollectionEditorialKindSchema,
    collectionId: IdSchema,
    locationId: IdSchema.nullish(),
    position: z.int().nonnegative().optional(),
    reason: z.string().trim().min(1).max(500),
    startsAt: IsoDateTimeSchema.nullish(),
    endsAt: IsoDateTimeSchema.nullish(),
  })
  .strict()
  .refine(
    (slot) => slot.kind !== 'city' || (slot.locationId !== null && slot.locationId !== undefined),
    { message: 'A city collection names the city it is for.', path: ['locationId'] },
  )
  .refine(
    (slot) =>
      slot.startsAt == null ||
      slot.endsAt == null ||
      Date.parse(slot.startsAt) < Date.parse(slot.endsAt),
    { message: 'A slot ends after it starts.', path: ['endsAt'] },
  );
export type CollectionEditorialSlotCreate = z.infer<typeof CollectionEditorialSlotCreateSchema>;

/**
 * Whether a share link may exist for this visibility.
 *
 * One function so the service, the admin console and the clients agree; the
 * alternative is three places that each decide whether to render a Copy Link
 * button, and one of them being wrong about `private`.
 */
export function isShareable(visibility: CollectionVisibility): boolean {
  return SHAREABLE_VISIBILITIES.includes(visibility);
}

/** Whether a collection appears in listings and may be followed. */
export function isListed(visibility: CollectionVisibility): boolean {
  return LISTED_VISIBILITIES.includes(visibility);
}
