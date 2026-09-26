/**
 * The CMS (`CMS-1`; feature map §35; P90 · TASK-090; ADR-116).
 *
 * > "Editorial CMS for homepage/masonry rules, landing pages, legal, content
 * > catalogs, navigation with role/plan/country visibility"
 *
 * ## One document model
 *
 * Six kinds of thing an editor writes — a page, a legal document, a homepage
 * band, a navigation menu, an announcement and a path's SEO metadata — and
 * every one of them has the same life: a **draft** nobody but the console
 * sees, a **publish** that freezes it into an immutable, numbered revision,
 * and a **published** body every surface reads. So they are one table with a
 * `type` and a `key`, and each type's body is a schema below. Editing never
 * touches what is live, and "what did the site say on 3 March" is a revision.
 *
 * ## Blocks, not HTML
 *
 * A page's body is a list of typed blocks — a heading, a paragraph, a list, a
 * link, an image, an FAQ pair, a call to action — rendered by React. There is
 * no HTML field anywhere in this file, so there is no `dangerouslySetInnerHTML`
 * on any surface and no sanitiser whose configuration somebody can get wrong.
 * Every string is text.
 *
 * ## Links are a path or `https:`
 *
 * The home page's bands are path-only (the `FeedSections` component already
 * refuses anything else, and an off-site link on a directory's home page is an
 * open redirect with a banner attached). Pages, menus and announcements may
 * also link to an `https:` URL — a footer's link to the company's social
 * pages — and never to `http:`, `javascript:` or a protocol-relative `//`.
 *
 * ## Localised, falling back once
 *
 * Each document holds one entry per locale (`CatalogLocaleSchema`, the content
 * catalogues' tag). A reader asks for its locale and gets the region's
 * `locale.default_language` for anything that has no entry in it — one level,
 * the catalogue rule (`cmsLocalized`) — and a draft cannot be published
 * without that default entry, so a published document always renders.
 *
 * ## Visibility is data
 *
 * Feature map §35's navigation row asks for "logged-out/member/organizer/Pro
 * menus" with "role/plan/country/flag visibility". None of those words is a
 * branch in code: a menu item carries a `CmsVisibility` rule naming an
 * audience, user types, role keys, plan **ids**, countries, flags and
 * platforms, and `cmsVisibleTo` decides. The rule is the flag-targeting one —
 * AND across dimensions, OR within one, an empty list constrains nothing, and
 * **a dimension the viewer cannot answer does not match**.
 */

import { z } from 'zod';

import { CatalogLocaleSchema } from './content-catalogs.js';
import { FEATURE_AUDIENCES, type FeatureAudience } from './feature-keys.js';
import { FlagKeySchema } from './flag-keys.js';
import { FLAG_PLATFORMS, type FlagPlatform } from './flags.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';
import { RoleKeySchema } from './rbac.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabularies
 * ---------------------------------------------------------------------------
 */

/** What an editor can write. Each is one row of feature map §35. */
export const CMS_DOCUMENT_TYPES = [
  /** §35 row 2: landing pages, FAQ, help centre, about, careers, blog, contact. */
  'page',
  /** §35 row 3: terms, privacy, community guidelines, safety policies. */
  'legal',
  /** §35 row 1: the home page's hero and bands. */
  'home_section',
  /** §35 row 5: the navigation manager. */
  'nav_menu',
  /** §35 row 6: in-app announcements and seasonal campaigns. */
  'announcement',
  /** §35 row 3: "SEO metadata", for a path no page owns (the home page, a search). */
  'seo',
] as const;
export const CmsDocumentTypeSchema = z.enum(CMS_DOCUMENT_TYPES);
export type CmsDocumentType = z.infer<typeof CmsDocumentTypeSchema>;

/**
 * `draft` has never been published; `published` is live; `unpublished` was
 * live and was taken down (its revisions remain, and a legal document's
 * acceptances still name them).
 */
export const CMS_DOCUMENT_STATUSES = ['draft', 'published', 'unpublished'] as const;
export const CmsDocumentStatusSchema = z.enum(CMS_DOCUMENT_STATUSES);
export type CmsDocumentStatus = z.infer<typeof CmsDocumentStatusSchema>;

/** §35 row 2, read left to right. "Landing pages (organizer, Plus, Pro, pricing, advertising)" are one kind. */
export const CMS_PAGE_KINDS = [
  'landing',
  'faq',
  'help',
  'about',
  'careers',
  'blog',
  'contact',
] as const;
export const CmsPageKindSchema = z.enum(CMS_PAGE_KINDS);
export type CmsPageKind = z.infer<typeof CmsPageKindSchema>;

/** §35 row 3: "terms, privacy, community guidelines, safety policies". A legal document's key. */
export const LEGAL_DOCUMENT_KINDS = [
  'terms',
  'privacy',
  'community_guidelines',
  'safety_policy',
] as const;
export const LegalDocumentKindSchema = z.enum(LEGAL_DOCUMENT_KINDS);
export type LegalDocumentKind = z.infer<typeof LegalDocumentKindSchema>;

/** §35 row 5: "web/mobile/footer". A navigation menu's key. */
export const CMS_NAV_MENUS = ['web', 'mobile', 'footer'] as const;
export const CmsNavMenuSchema = z.enum(CMS_NAV_MENUS);
export type CmsNavMenu = z.infer<typeof CmsNavMenuSchema>;

/**
 * §35 row 1, read left to right: "Homepage hero, headings, sections, …
 * featured categories/businesses/products/events/groups/cities, Hot & New,
 * collections, city guides, editorial stories, banners, testimonials".
 *
 * The kind tells a surface how to *draw* a band; it does not make the band
 * fetch anything. Every item is written by the editor (PRD §12 q729).
 */
export const CMS_HOME_SECTION_KINDS = [
  'hero',
  'heading',
  'section',
  'featured_categories',
  'featured_businesses',
  'featured_products',
  'featured_events',
  'featured_groups',
  'featured_cities',
  'hot_new',
  'collections',
  'city_guides',
  'stories',
  'banner',
  'testimonials',
] as const;
export const CmsHomeSectionKindSchema = z.enum(CMS_HOME_SECTION_KINDS);
export type CmsHomeSectionKind = z.infer<typeof CmsHomeSectionKindSchema>;

/** How an announcement is drawn. Presentation only — nothing branches on it. */
export const CMS_ANNOUNCEMENT_TONES = ['info', 'promotion', 'warning'] as const;
export const CmsAnnouncementToneSchema = z.enum(CMS_ANNOUNCEMENT_TONES);
export type CmsAnnouncementTone = z.infer<typeof CmsAnnouncementToneSchema>;

/*
 * ---------------------------------------------------------------------------
 * Primitives
 * ---------------------------------------------------------------------------
 */

/**
 * A slug: lower-case words joined by single hyphens. A page's and a band's
 * key — and a band's key is its `FeedSection.key`, hence 64.
 */
export const CmsSlugSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u, 'Expected lower-case words joined by hyphens');

/**
 * A same-origin path. `DeepLinkTemplateSchema`'s rule without its `{}`
 * placeholders: begins with exactly one `/`, contains no `..`, no backslash
 * and no whitespace — so a browser can never read it as another host.
 */
export const CmsPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(
    /^\/(?!\/)[A-Za-z0-9\-._~%!$&'()*+,;=:@/?#]*$/u,
    'Expected a path beginning with a single "/", not a full URL',
  )
  .refine((value) => !value.includes('..'), 'A path may not contain ".."');

/** An absolute `https:` URL — the only off-site link the CMS will store. */
export const CmsHttpsUrlSchema = z
  .url({ protocol: /^https$/u, hostname: z.regexes.domain })
  .max(1_000);

/**
 * Where a page, a menu item or an announcement may link: a path, or `https:`.
 *
 * The union's own message, because zod's default for a union is "Invalid
 * input" — which tells an editor who typed `javascript:` nothing (P90c).
 */
export const CmsLinkSchema = z.union([CmsPathSchema, CmsHttpsUrlSchema], {
  error: 'Expected a path beginning with a single "/", or an https:// address',
});

/** Whether a stored link leaves the site — a surface adds `rel="noopener"` and an icon. */
export function cmsLinkIsExternal(href: string): boolean {
  return href.startsWith('https:');
}

/**
 * An icon's name. Each client maps it onto its own icon set and draws nothing
 * for a name it does not know, so this is a shape, not a list: a closed list
 * here would be a deploy for every icon an editor wants.
 */
export const CmsIconSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u, 'Expected a kebab-case icon name');

/** A key naming one item inside a document (a menu item's `id`). */
export const CmsItemIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/u, 'Expected lower-case words joined by - or _');

const MAX_LOCALES = 40;

/**
 * One entry per locale, at least one. The key is `CatalogLocaleSchema`.
 *
 * A plain record rather than an array of `{locale, …}`, so "two entries for
 * `en`" is unrepresentable rather than a refinement somebody forgets.
 */
export function cmsLocalizedSchema<T extends z.ZodType>(value: T) {
  return z
    .record(CatalogLocaleSchema, value)
    .refine((entries) => Object.keys(entries).length > 0, 'Add at least one language')
    .refine(
      (entries) => Object.keys(entries).length <= MAX_LOCALES,
      `At most ${MAX_LOCALES} languages`,
    );
}

const Text = (max: number) => z.string().trim().min(1).max(max);

/*
 * ---------------------------------------------------------------------------
 * Blocks
 * ---------------------------------------------------------------------------
 */

export const CMS_BLOCK_TYPES = [
  'heading',
  'paragraph',
  'list',
  'link',
  'image',
  'faq',
  'cta',
] as const;

export const CmsBlockSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('heading'),
    /** `h1` is the page's own title, so a block heading starts at `h2`. */
    level: z.union([z.literal(2), z.literal(3), z.literal(4)]),
    text: Text(300),
  }),
  z.strictObject({ type: z.literal('paragraph'), text: Text(10_000) }),
  z.strictObject({
    type: z.literal('list'),
    ordered: z.boolean(),
    items: z.array(Text(2_000)).min(1).max(100),
  }),
  z.strictObject({ type: z.literal('link'), label: Text(200), href: CmsLinkSchema }),
  z.strictObject({
    type: z.literal('image'),
    /** A `media` row of owner type `cms`, resolved by the surface like any other image. */
    mediaId: IdSchema,
    /** Empty for a decorative image; never absent, so an editor has to decide. */
    alt: z.string().trim().max(300),
    caption: z.string().trim().max(500).nullable(),
  }),
  z.strictObject({ type: z.literal('faq'), question: Text(500), answer: Text(10_000) }),
  z.strictObject({ type: z.literal('cta'), label: Text(80), href: CmsLinkSchema }),
]);
export type CmsBlock = z.infer<typeof CmsBlockSchema>;

export const CmsBlocksSchema = z.array(CmsBlockSchema).max(300);

/** Per-locale SEO metadata a page or a legal document carries. Every field optional in effect. */
export const CmsSeoFieldsSchema = z.strictObject({
  /** `null` means "the document's title". */
  title: z.string().trim().min(1).max(200).nullable(),
  description: z.string().trim().min(1).max(500).nullable(),
});
export type CmsSeoFields = z.infer<typeof CmsSeoFieldsSchema>;

/*
 * ---------------------------------------------------------------------------
 * Visibility
 * ---------------------------------------------------------------------------
 */

export const CMS_AUDIENCES = ['anyone', 'signed_out', 'signed_in'] as const;
export const CmsAudienceSchema = z.enum(CMS_AUDIENCES);
export type CmsAudience = z.infer<typeof CmsAudienceSchema>;

const MAX_RULE_VALUES = 50;
const uniqueList = <T extends z.ZodType>(value: T) =>
  z
    .array(value)
    .max(MAX_RULE_VALUES)
    .refine((values) => new Set(values).size === values.length, 'Each value once');

/**
 * Who sees a menu item or an announcement.
 *
 * - `audience` — signed out, signed in, or anyone.
 * - `userTypes`, `roles`, `planIds`, `countries`, `platforms` — the viewer
 *   must match **one** value of each list that is not empty.
 * - `flags` — every flag listed must be **on** for the viewer: a flag here is
 *   a precondition ("show the Talk link when `talk_forum` is on"), and two
 *   preconditions are both required.
 *
 * A rule that asks for a signed-out viewer *and* something only an account
 * has (a user type, a role, a plan) can match nobody, and is refused rather
 * than stored as a menu item nobody will ever see.
 */
export const CmsVisibilitySchema = z
  .strictObject({
    audience: CmsAudienceSchema,
    userTypes: uniqueList(z.enum(FEATURE_AUDIENCES)),
    roles: uniqueList(RoleKeySchema),
    /** `plans.id` — never a plan's name (CLAUDE.md: never branch on plan names). */
    planIds: uniqueList(IdSchema),
    countries: uniqueList(CountryCodeSchema),
    flags: uniqueList(FlagKeySchema),
    platforms: uniqueList(z.enum(FLAG_PLATFORMS)),
  })
  .refine(
    (rule) =>
      rule.audience !== 'signed_out' ||
      (rule.userTypes.length === 0 && rule.roles.length === 0 && rule.planIds.length === 0),
    {
      message: 'A signed-out visitor has no user type, role or plan, so this rule matches nobody',
      path: ['audience'],
    },
  );
export type CmsVisibility = z.infer<typeof CmsVisibilitySchema>;

/** Visible to everybody everywhere: the rule a new item starts with. */
export const CMS_VISIBLE_TO_ANYONE: CmsVisibility = Object.freeze({
  audience: 'anyone',
  userTypes: [],
  roles: [],
  planIds: [],
  countries: [],
  flags: [],
  platforms: [],
});

/**
 * What the server knows about the viewer. Every fact is established by the
 * server — the session, the entitlement matrix, the edge's country header,
 * the flag evaluator — and never by a query parameter, except the platform,
 * which the server cannot know and which grants nothing on its own.
 *
 * `planIds` and `flagsOn` are `undefined` when they were not resolved — the
 * reader resolves them only when a rule asks — and an unresolved fact matches
 * no rule that constrains it.
 */
export interface CmsViewer {
  readonly signedIn: boolean;
  readonly userType?: FeatureAudience | undefined;
  readonly roles: readonly string[];
  readonly planIds?: readonly string[] | undefined;
  readonly country?: string | undefined;
  readonly flagsOn?: ReadonlySet<string> | undefined;
  readonly platform?: FlagPlatform | undefined;
}

const oneOf = (allowed: readonly string[], value: string | undefined): boolean =>
  allowed.length === 0 || (value !== undefined && allowed.includes(value));

/** Does this rule show the thing to this viewer? Pure; the only place the rule is decided. */
export function cmsVisibleTo(rule: CmsVisibility, viewer: CmsViewer): boolean {
  if (rule.audience === 'signed_out' && viewer.signedIn) return false;
  if (rule.audience === 'signed_in' && !viewer.signedIn) return false;
  if (!oneOf(rule.userTypes, viewer.userType)) return false;
  if (rule.roles.length > 0 && !rule.roles.some((role) => viewer.roles.includes(role))) {
    return false;
  }
  if (rule.planIds.length > 0) {
    const held = viewer.planIds;
    if (held === undefined || !rule.planIds.some((id) => held.includes(id))) return false;
  }
  if (!oneOf(rule.countries, viewer.country)) return false;
  if (rule.flags.length > 0) {
    const on = viewer.flagsOn;
    if (on === undefined || !rule.flags.every((flag) => on.has(flag))) return false;
  }
  return oneOf(rule.platforms, viewer.platform);
}

/**
 * Which expensive facts a set of rules needs — so a menu nobody plan-gated
 * never asks the entitlement matrix, and one nobody flag-gated never runs the
 * flag evaluator.
 */
export function cmsVisibilityNeeds(rules: readonly CmsVisibility[]): {
  readonly plans: boolean;
  readonly flags: boolean;
} {
  return {
    plans: rules.some((rule) => rule.planIds.length > 0),
    flags: rules.some((rule) => rule.flags.length > 0),
  };
}

/*
 * ---------------------------------------------------------------------------
 * Bodies, one per type
 * ---------------------------------------------------------------------------
 */

const PageLocaleSchema = z.strictObject({
  title: Text(200),
  summary: z.string().trim().min(1).max(500).nullable(),
  blocks: CmsBlocksSchema,
  seo: CmsSeoFieldsSchema,
});

/** §35 row 2. Keyed by its slug. */
export const CmsPageBodySchema = z.strictObject({
  kind: CmsPageKindSchema,
  locales: cmsLocalizedSchema(PageLocaleSchema),
  /** The page's social-card image, a `cms` media id. */
  ogMediaId: IdSchema.nullable(),
  noindex: z.boolean(),
});
export type CmsPageBody = z.infer<typeof CmsPageBodySchema>;

const LegalLocaleSchema = z.strictObject({
  title: Text(200),
  blocks: CmsBlocksSchema,
  seo: CmsSeoFieldsSchema,
  /** "What changed", shown beside a request to accept again. */
  changeSummary: z.string().trim().min(1).max(2_000).nullable(),
});

/**
 * §35 row 3. Keyed by its kind, one document per kind (PRD §12 q726).
 *
 * `requiresAcceptance` is the editor's statement that **this** version is a
 * change every account must agree to again. A typo fix publishes without it,
 * and an account that accepted an earlier version is not asked again.
 */
export const LegalDocumentBodySchema = z.strictObject({
  locales: cmsLocalizedSchema(LegalLocaleSchema),
  requiresAcceptance: z.boolean(),
});
export type LegalDocumentBody = z.infer<typeof LegalDocumentBodySchema>;

const HeadingLocaleSchema = z.strictObject({
  title: Text(200),
  subtitle: z.string().trim().min(1).max(500).nullable(),
});

const scheduleRefinement = <T extends { startsAt: string | null; endsAt: string | null }>(
  body: T,
): boolean =>
  body.startsAt === null ||
  body.endsAt === null ||
  new Date(body.endsAt).getTime() > new Date(body.startsAt).getTime();

/** One card inside a band. Written by the editor; nothing is fetched for it (q729). */
export const CmsHomeSectionItemSchema = z.strictObject({
  mediaId: IdSchema.nullable(),
  href: CmsPathSchema.nullable(),
  locales: cmsLocalizedSchema(HeadingLocaleSchema),
});
export type CmsHomeSectionItem = z.infer<typeof CmsHomeSectionItemSchema>;

/** The largest `afterPosition` a band may name — past it, nobody scrolls far enough to see it. */
export const CMS_MAX_SECTION_POSITION = 500;

/** §35 row 1. Keyed by a slug. */
export const CmsHomeSectionBodySchema = z
  .strictObject({
    kind: CmsHomeSectionKindSchema,
    /** `global`, or the one country whose home page carries it (`FeedSectionContext.region`). */
    region: z.union([z.literal('global'), CountryCodeSchema]),
    /** `0` is above the grid; `n` is after the nth card (`FeedSection.afterPosition`). */
    afterPosition: z.int().min(0).max(CMS_MAX_SECTION_POSITION),
    /** A seasonal band's window. `null` is open-ended. */
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    locales: cmsLocalizedSchema(HeadingLocaleSchema),
    mediaId: IdSchema.nullable(),
    href: CmsPathSchema.nullable(),
    items: z.array(CmsHomeSectionItemSchema).max(24),
  })
  .refine(scheduleRefinement, { message: 'The end must be after the start', path: ['endsAt'] });
export type CmsHomeSectionBody = z.infer<typeof CmsHomeSectionBodySchema>;

export const CmsNavItemSchema = z.strictObject({
  id: CmsItemIdSchema,
  /** One level of nesting: a parent must be a top-level item of the same menu. */
  parentId: CmsItemIdSchema.nullable(),
  icon: CmsIconSchema.nullable(),
  href: CmsLinkSchema,
  labels: cmsLocalizedSchema(Text(80)),
  visibility: CmsVisibilitySchema,
});
export type CmsNavItem = z.infer<typeof CmsNavItemSchema>;

/** §35 row 5. Keyed by the menu. Array order is display order. */
export const CmsNavMenuBodySchema = z
  .strictObject({ items: z.array(CmsNavItemSchema).max(100) })
  .superRefine((body, context) => {
    const ids = new Set<string>();
    const topLevel = new Set(
      body.items.filter((item) => item.parentId === null).map((item) => item.id),
    );
    body.items.forEach((item, index) => {
      if (ids.has(item.id)) {
        context.addIssue({
          code: 'custom',
          message: 'Two items share this id',
          path: ['items', index, 'id'],
        });
      }
      ids.add(item.id);
      if (item.parentId !== null && !topLevel.has(item.parentId)) {
        context.addIssue({
          code: 'custom',
          message: 'A parent must be a top-level item of this menu',
          path: ['items', index, 'parentId'],
        });
      }
    });
  });
export type CmsNavMenuBody = z.infer<typeof CmsNavMenuBodySchema>;

const AnnouncementLocaleSchema = z.strictObject({
  title: Text(120),
  body: Text(1_000),
  ctaLabel: z.string().trim().min(1).max(60).nullable(),
});

/** §35 row 6, the in-app half ("app announcements, seasonal campaigns"). Keyed by a slug. */
export const CmsAnnouncementBodySchema = z
  .strictObject({
    tone: CmsAnnouncementToneSchema,
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    locales: cmsLocalizedSchema(AnnouncementLocaleSchema),
    href: CmsLinkSchema.nullable(),
    dismissible: z.boolean(),
    visibility: CmsVisibilitySchema,
  })
  .refine(scheduleRefinement, { message: 'The end must be after the start', path: ['endsAt'] });
export type CmsAnnouncementBody = z.infer<typeof CmsAnnouncementBodySchema>;

/** §35 row 3's "SEO metadata" for a path no page owns. Keyed by the path. */
export const CmsSeoBodySchema = z.strictObject({
  locales: cmsLocalizedSchema(
    z.strictObject({ title: Text(200), description: z.string().trim().min(1).max(500).nullable() }),
  ),
  ogMediaId: IdSchema.nullable(),
  noindex: z.boolean(),
});
export type CmsSeoBody = z.infer<typeof CmsSeoBodySchema>;

/** The body schema of each type — the one place the pairing is written. */
export const CMS_BODY_SCHEMAS = {
  page: CmsPageBodySchema,
  legal: LegalDocumentBodySchema,
  home_section: CmsHomeSectionBodySchema,
  nav_menu: CmsNavMenuBodySchema,
  announcement: CmsAnnouncementBodySchema,
  seo: CmsSeoBodySchema,
} as const satisfies Record<CmsDocumentType, z.ZodType>;

export interface CmsBodies {
  page: CmsPageBody;
  legal: LegalDocumentBody;
  home_section: CmsHomeSectionBody;
  nav_menu: CmsNavMenuBody;
  announcement: CmsAnnouncementBody;
  seo: CmsSeoBody;
}

/** The key schema of each type: a slug, a closed kind, a menu, or a path. */
export const CMS_KEY_SCHEMAS = {
  page: CmsSlugSchema,
  legal: LegalDocumentKindSchema,
  home_section: CmsSlugSchema,
  nav_menu: CmsNavMenuSchema,
  announcement: CmsSlugSchema,
  seo: CmsPathSchema,
} as const satisfies Record<CmsDocumentType, z.ZodType<string>>;

/**
 * Every kind a document can carry — a page's (`CMS_PAGE_KINDS`) or a homepage
 * band's (`CMS_HOME_SECTION_KINDS`). The two vocabularies are disjoint, so one
 * list filters both (P90c: the console's Homepage and Featured Content, Landing
 * Pages and Help/FAQ are one type each, split by kind).
 */
export const CMS_DOCUMENT_KINDS = [...CMS_PAGE_KINDS, ...CMS_HOME_SECTION_KINDS] as const;
export const CmsDocumentKindSchema = z.enum(CMS_DOCUMENT_KINDS);
export type CmsDocumentKind = z.infer<typeof CmsDocumentKindSchema>;

/**
 * The kind a body carries, or `null` for a type that has none. Read off the
 * stored JSON, so a draft saved before a schema change answers `null` rather
 * than throwing — the console list is a coverage aid, not a place to fail.
 */
export function cmsBodyKind(type: CmsDocumentType, body: unknown): CmsDocumentKind | null {
  if (type !== 'page' && type !== 'home_section') return null;
  if (typeof body !== 'object' || body === null) return null;
  const parsed = CmsDocumentKindSchema.safeParse((body as { kind?: unknown }).kind);
  return parsed.success ? parsed.data : null;
}

/** The locales a body carries, whatever its type. */
export function cmsBodyLocales(type: CmsDocumentType, body: unknown): string[] {
  if (type === 'nav_menu') {
    const menu = body as CmsNavMenuBody;
    return [...new Set(menu.items.flatMap((item) => Object.keys(item.labels)))].toSorted();
  }
  return Object.keys((body as { locales: Record<string, unknown> }).locales).toSorted();
}

/**
 * Every place a body is missing the platform's default language — what a
 * publish refuses (a published document must render for everybody).
 * Paths are zod-style, for the console's field errors.
 */
export function cmsMissingLocale(
  type: CmsDocumentType,
  body: unknown,
  locale: string,
): (string | number)[][] {
  const missing: (string | number)[][] = [];
  const need = (record: Record<string, unknown>, path: (string | number)[]) => {
    if (!(locale in record)) missing.push(path);
  };
  switch (type) {
    case 'nav_menu': {
      (body as CmsNavMenuBody).items.forEach((item, index) =>
        need(item.labels, ['items', index, 'labels']),
      );
      break;
    }
    case 'home_section': {
      const section = body as CmsHomeSectionBody;
      need(section.locales, ['locales']);
      section.items.forEach((item, index) => need(item.locales, ['items', index, 'locales']));
      break;
    }
    default: {
      need((body as { locales: Record<string, unknown> }).locales, ['locales']);
    }
  }
  return missing;
}

/*
 * ---------------------------------------------------------------------------
 * Locale fallback, schedule, legal acceptance, cache tags — pure rules
 * ---------------------------------------------------------------------------
 */

/**
 * The entry for `requested`, else the entry for `fallback`, else nothing.
 * One level, the content catalogues' rule — `pt-BR` does not walk to `pt`.
 */
export function cmsLocalized<T>(
  entries: Readonly<Record<string, T>>,
  requested: string | undefined,
  fallback: string,
): { readonly locale: string; readonly value: T } | null {
  if (requested !== undefined && Object.hasOwn(entries, requested)) {
    return { locale: requested, value: entries[requested] as T };
  }
  if (Object.hasOwn(entries, fallback)) {
    return { locale: fallback, value: entries[fallback] as T };
  }
  return null;
}

/** Is a scheduled thing live at `now`? Start inclusive, end exclusive; `null` is open. */
export function cmsScheduledNow(
  window: { readonly startsAt: string | null; readonly endsAt: string | null },
  now: Date,
): boolean {
  const at = now.getTime();
  if (window.startsAt !== null && at < new Date(window.startsAt).getTime()) return false;
  return window.endsAt === null || at < new Date(window.endsAt).getTime();
}

/**
 * Must this account accept a legal document again?
 *
 * `requiredVersion` is the newest published version marked
 * `requiresAcceptance` (or `null` if none ever was); an account needs to act
 * when it has accepted nothing at or after that version. Accepting a later
 * version counts — it is the same document, and the later text includes the
 * change.
 */
export function legalNeedsAcceptance(
  requiredVersion: number | null,
  acceptedVersions: readonly number[],
): boolean {
  if (requiredVersion === null) return false;
  return !acceptedVersions.some((version) => version >= requiredVersion);
}

/** Every cache tag starts with this, so a receiver can refuse anything else. */
export const CMS_CACHE_TAG_PREFIX = 'cms:';

/**
 * The cache tags a change to one document invalidates.
 *
 * The API sends these on publish and `apps/web` tags its `"use cache"` reads
 * with them — one function, so the sender and the receiver cannot spell a tag
 * two ways (an invalidation that never matches is indistinguishable from a
 * cache that works). A path is not put in a tag: every SEO entry shares one.
 */
export function cmsCacheTagsFor(type: CmsDocumentType, key: string): string[] {
  switch (type) {
    case 'page': {
      return [cmsCacheTag.page(key), cmsCacheTag.pages];
    }
    case 'legal': {
      return [cmsCacheTag.legal(key)];
    }
    case 'home_section': {
      return [cmsCacheTag.home];
    }
    case 'nav_menu': {
      return [cmsCacheTag.nav(key)];
    }
    case 'announcement': {
      return [cmsCacheTag.announcements];
    }
    case 'seo': {
      return [cmsCacheTag.seo];
    }
  }
}

export const cmsCacheTag = {
  page: (slug: string) => `${CMS_CACHE_TAG_PREFIX}page:${slug}`,
  pages: `${CMS_CACHE_TAG_PREFIX}pages`,
  legal: (kind: string) => `${CMS_CACHE_TAG_PREFIX}legal:${kind}`,
  home: `${CMS_CACHE_TAG_PREFIX}home`,
  nav: (menu: string) => `${CMS_CACHE_TAG_PREFIX}nav:${menu}`,
  announcements: `${CMS_CACHE_TAG_PREFIX}announcements`,
  seo: `${CMS_CACHE_TAG_PREFIX}seo`,
} as const;

/** What the API POSTs to a surface's revalidation endpoint. Signed; see `@jeiger/contracts/cms-crypto`. */
export const CmsRevalidationRequestSchema = z.strictObject({
  tags: z
    .array(
      z
        .string()
        .min(CMS_CACHE_TAG_PREFIX.length + 1)
        .max(256)
        .refine((tag) => tag.startsWith(CMS_CACHE_TAG_PREFIX), 'Not a CMS cache tag'),
    )
    .min(1)
    .max(50),
});
export type CmsRevalidationRequest = z.infer<typeof CmsRevalidationRequestSchema>;

/** The header the signature travels in: `t=<unix seconds>,v1=<hex HMAC-SHA256>`. */
export const CMS_SIGNATURE_HEADER = 'x-jeiger-signature';
/** How old a signature may be before a receiver refuses it. */
export const CMS_SIGNATURE_TOLERANCE_SECONDS = 300;

/*
 * ---------------------------------------------------------------------------
 * Wire — public reads
 * ---------------------------------------------------------------------------
 */

export const CmsLocaleQuerySchema = z.strictObject({ locale: CatalogLocaleSchema.optional() });

export const CmsPageViewSchema = z.strictObject({
  slug: CmsSlugSchema,
  kind: CmsPageKindSchema,
  /** The locale actually served — the request's, or the fallback. */
  locale: CatalogLocaleSchema,
  title: z.string(),
  summary: z.string().nullable(),
  blocks: CmsBlocksSchema,
  seo: CmsSeoFieldsSchema,
  ogMediaId: IdSchema.nullable(),
  noindex: z.boolean(),
  version: z.int().positive(),
  publishedAt: IsoDateTimeSchema,
});
export type CmsPageView = z.infer<typeof CmsPageViewSchema>;

export const CmsPageListSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      slug: CmsSlugSchema,
      kind: CmsPageKindSchema,
      locale: CatalogLocaleSchema,
      title: z.string(),
      summary: z.string().nullable(),
      publishedAt: IsoDateTimeSchema,
    }),
  ),
});
export type CmsPageList = z.infer<typeof CmsPageListSchema>;

export const LegalDocumentViewSchema = z.strictObject({
  kind: LegalDocumentKindSchema,
  version: z.int().positive(),
  /** Is **this** version one every account is asked to accept? */
  requiresAcceptance: z.boolean(),
  locale: CatalogLocaleSchema,
  title: z.string(),
  blocks: CmsBlocksSchema,
  seo: CmsSeoFieldsSchema,
  changeSummary: z.string().nullable(),
  /** When this version was published — the date the text took effect. */
  publishedAt: IsoDateTimeSchema,
  /** `true` when a newer version exists; an old version is still readable. */
  superseded: z.boolean(),
});
export type LegalDocumentView = z.infer<typeof LegalDocumentViewSchema>;

const CmsNavLeafSchema = z.strictObject({
  id: CmsItemIdSchema,
  label: z.string(),
  href: z.string(),
  external: z.boolean(),
  icon: CmsIconSchema.nullable(),
  children: z.array(z.never()).max(0),
});

export const CmsNavNodeSchema = z.strictObject({
  id: CmsItemIdSchema,
  label: z.string(),
  href: z.string(),
  external: z.boolean(),
  icon: CmsIconSchema.nullable(),
  children: z.array(CmsNavLeafSchema),
});
export type CmsNavNode = z.infer<typeof CmsNavNodeSchema>;

/** `GET /cms/navigation/:menu` — the menu **as this viewer sees it**. Empty when unpublished. */
export const CmsNavigationViewSchema = z.strictObject({
  menu: CmsNavMenuSchema,
  /** `null` when the menu has never been published. */
  version: z.int().positive().nullable(),
  items: z.array(CmsNavNodeSchema),
});
export type CmsNavigationView = z.infer<typeof CmsNavigationViewSchema>;

export const CmsAnnouncementViewSchema = z.strictObject({
  key: CmsSlugSchema,
  /** A client that remembers a dismissal keys it on `key` **and** `version`, so an edit shows again. */
  version: z.int().positive(),
  tone: CmsAnnouncementToneSchema,
  locale: CatalogLocaleSchema,
  title: z.string(),
  body: z.string(),
  ctaLabel: z.string().nullable(),
  href: z.string().nullable(),
  external: z.boolean(),
  dismissible: z.boolean(),
  endsAt: IsoDateTimeSchema.nullable(),
});
export type CmsAnnouncementView = z.infer<typeof CmsAnnouncementViewSchema>;

export const CmsAnnouncementListSchema = z.strictObject({
  items: z.array(CmsAnnouncementViewSchema),
});
export type CmsAnnouncementList = z.infer<typeof CmsAnnouncementListSchema>;

export const CmsSeoViewSchema = z.strictObject({
  path: CmsPathSchema,
  locale: CatalogLocaleSchema,
  title: z.string(),
  description: z.string().nullable(),
  ogMediaId: IdSchema.nullable(),
  noindex: z.boolean(),
});
export type CmsSeoView = z.infer<typeof CmsSeoViewSchema>;

/*
 * ---------------------------------------------------------------------------
 * Wire — the viewer's own legal status
 * ---------------------------------------------------------------------------
 */

export const MyLegalStatusSchema = z.strictObject({
  documents: z.array(
    z.strictObject({
      kind: LegalDocumentKindSchema,
      /** The published version, or `null` when this document has never been published. */
      currentVersion: z.int().positive().nullable(),
      /** The newest version marked `requiresAcceptance`. */
      requiredVersion: z.int().positive().nullable(),
      acceptedVersion: z.int().positive().nullable(),
      acceptedAt: IsoDateTimeSchema.nullable(),
      needsAcceptance: z.boolean(),
    }),
  ),
});
export type MyLegalStatus = z.infer<typeof MyLegalStatusSchema>;

export const LegalAcceptanceRequestSchema = z.strictObject({
  kind: LegalDocumentKindSchema,
  version: z.int().positive(),
});
export type LegalAcceptanceRequest = z.infer<typeof LegalAcceptanceRequestSchema>;

export const LegalAcceptanceSchema = z.strictObject({
  kind: LegalDocumentKindSchema,
  version: z.int().positive(),
  acceptedAt: IsoDateTimeSchema,
});
export type LegalAcceptance = z.infer<typeof LegalAcceptanceSchema>;

/*
 * ---------------------------------------------------------------------------
 * Wire — the console
 * ---------------------------------------------------------------------------
 */

export const CmsDocumentSummarySchema = z.strictObject({
  id: IdSchema,
  type: CmsDocumentTypeSchema,
  key: z.string(),
  status: CmsDocumentStatusSchema,
  /** The draft's `kind` for a page or a band (`cmsBodyKind`); `null` for every other type. */
  kind: CmsDocumentKindSchema.nullable(),
  /** The newest published version, `null` if never published. */
  publishedVersion: z.int().positive().nullable(),
  publishedAt: IsoDateTimeSchema.nullable(),
  /** Whether the draft differs from what is live. */
  hasUnpublishedChanges: z.boolean(),
  /** The languages the draft carries — the Localization node's coverage view. */
  locales: z.array(CatalogLocaleSchema),
  updatedAt: IsoDateTimeSchema,
});
export type CmsDocumentSummary = z.infer<typeof CmsDocumentSummarySchema>;

export const CmsDocumentListSchema = z.strictObject({
  items: z.array(CmsDocumentSummarySchema),
  total: z.int().nonnegative(),
});
export type CmsDocumentList = z.infer<typeof CmsDocumentListSchema>;

export const CmsRevisionSummarySchema = z.strictObject({
  version: z.int().positive(),
  requiresAcceptance: z.boolean(),
  publishedAt: IsoDateTimeSchema,
  publishedBy: IdSchema.nullable(),
});
export type CmsRevisionSummary = z.infer<typeof CmsRevisionSummarySchema>;

export const CmsDocumentDetailSchema = z.strictObject({
  ...CmsDocumentSummarySchema.shape,
  draft: z.unknown(),
  published: z.unknown().nullable(),
  revisions: z.array(CmsRevisionSummarySchema),
});
export type CmsDocumentDetail = z.infer<typeof CmsDocumentDetailSchema>;

export const CmsRevisionDetailSchema = z.strictObject({
  ...CmsRevisionSummarySchema.shape,
  body: z.unknown(),
});
export type CmsRevisionDetail = z.infer<typeof CmsRevisionDetailSchema>;

export const LegalAcceptanceCountsSchema = z.strictObject({
  kind: LegalDocumentKindSchema,
  versions: z.array(
    z.strictObject({
      version: z.int().positive(),
      requiresAcceptance: z.boolean(),
      publishedAt: IsoDateTimeSchema,
      /** Accounts that accepted this version. A count; nobody is named. */
      acceptances: z.int().nonnegative(),
    }),
  ),
});
export type LegalAcceptanceCounts = z.infer<typeof LegalAcceptanceCountsSchema>;
