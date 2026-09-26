/**
 * The CMS consoles as data (P90c · TASK-090c; `CMS-1`; feature map §35, §40;
 * ADR-116).
 *
 * §40 gives CMS eight children and Notifications one more (Campaigns), while
 * the API has six document types. They do not map one to one, and this table
 * is the one place the mapping is written:
 *
 * - **Homepage** and **Featured Content** are both `home_section` documents —
 *   the task line says "Featured Content is `home_section`s" — split by the
 *   draft's `kind`: the six `featured_*` kinds are Featured Content, every
 *   other band is the Homepage. The masonry's rules are not a CMS document at
 *   all; they are Home Feed ▸ Masonry Rules (HOME-7), and both screens link
 *   there rather than offering a second editor.
 * - **Landing Pages** and **Help/FAQ** are both `page` documents: `faq` and
 *   `help` are Help/FAQ, and the rest of §35 row 2 (landing, about, careers,
 *   blog, contact) is Landing Pages.
 * - **Legal**, **Navigation** and **SEO** are one type each; Legal and
 *   Navigation have a closed key set (four kinds, three menus).
 * - **Localization** is not a type: it is every document's language coverage,
 *   read-only, plus a pointer to the content catalogues (P18), which §35 row 4
 *   names and which are localised per row.
 * - **Campaigns** (Notifications) is `announcement` — the in-app half of §35
 *   row 6. Email and push campaigns are TASK-090d, blocked on PRD §12 q731.
 *
 * A test holds the kind splits to the contracts vocabularies in both
 * directions, so a new band kind cannot ship without a home.
 *
 * Pure and not `server-only`: the pages, the editor and the tests import it.
 */

import {
  CMS_BODY_SCHEMAS,
  CMS_HOME_SECTION_KINDS,
  CMS_NAV_MENUS,
  CMS_PAGE_KINDS,
  CMS_VISIBLE_TO_ANYONE,
  fieldErrorsFromZod,
  LEGAL_DOCUMENT_KINDS,
  type CmsDocumentDetail,
  type CmsDocumentKind,
  type CmsDocumentStatus,
  type CmsDocumentType,
  type CmsHomeSectionKind,
  type CmsPageKind,
  type FieldError,
  type PermissionKey,
} from '@jeiger/contracts';

/** What the reads ask (`/admin/cms/*` GETs), and so what every screen is drawn with. */
export const CMS_READ: PermissionKey = 'permission.cms.read';
/** What every write asks. A form is drawn only for a holder of this. */
export const CMS_MANAGE: PermissionKey = 'permission.cms.manage';

/** Where Home Feed ▸ Masonry Rules lives — the masonry's own editor (HOME-7). */
export const MASONRY_RULES_PATH = '/home-feed/masonry-rules';

export interface CmsConsole {
  /** The §40 label, exactly — `nav.test.ts` compares on it. */
  readonly label: string;
  /** The node's path, as `lib/nav.ts` derives it. */
  readonly path: string;
  readonly type: CmsDocumentType;
  /** The draft kinds this node shows; `undefined` for a type with no kind. */
  readonly kinds?: readonly CmsDocumentKind[];
  /** A closed key set (legal kinds, menus): the "new" form offers only the missing ones. */
  readonly fixedKeys?: readonly string[];
  /** What one document is called on this screen. */
  readonly noun: string;
  readonly description: string;
}

const FEATURED_KINDS = [
  'featured_categories',
  'featured_businesses',
  'featured_products',
  'featured_events',
  'featured_groups',
  'featured_cities',
] as const satisfies readonly CmsHomeSectionKind[];

const HOMEPAGE_KINDS = CMS_HOME_SECTION_KINDS.filter(
  (kind) => !(FEATURED_KINDS as readonly string[]).includes(kind),
);

const HELP_KINDS = ['faq', 'help'] as const satisfies readonly CmsPageKind[];
const LANDING_KINDS = CMS_PAGE_KINDS.filter(
  (kind) => !(HELP_KINDS as readonly string[]).includes(kind),
);

export const CMS_CONSOLES: readonly CmsConsole[] = [
  {
    label: 'Homepage',
    path: '/cms/homepage',
    type: 'home_section',
    kinds: HOMEPAGE_KINDS,
    noun: 'band',
    description:
      'The hero, headings, sections, banners, collections, city guides, stories and testimonials the home page carries (§35 row 1). Each band has a region, a position above or inside the masonry and an optional seasonal window. Every item in a band is written here — nothing is fetched for it (PRD §12 q729).',
  },
  {
    label: 'Landing Pages',
    path: '/cms/landing-pages',
    type: 'page',
    kinds: LANDING_KINDS,
    noun: 'page',
    description:
      'Landing pages (organizer, Plus, Pro, pricing, advertising), about, careers, blog and contact (§35 row 2). Pages are typed blocks rather than HTML, and are served at /p/<slug> on the consumer site.',
  },
  {
    label: 'Featured Content',
    path: '/cms/featured-content',
    type: 'home_section',
    kinds: FEATURED_KINDS,
    noun: 'band',
    description:
      'Home-page bands featuring categories, businesses, products, events, groups or cities (§35 row 1). Each featured item is written by an editor — a title, a picture and a path — so a business that renames stays as written here until somebody changes it (PRD §12 q729).',
  },
  {
    label: 'Help/FAQ',
    path: '/cms/help-faq',
    type: 'page',
    kinds: HELP_KINDS,
    noun: 'page',
    description:
      'The FAQ and the help centre (§35 row 2), as pages of typed blocks. A question-and-answer pair is its own block, so the site can draw it as one.',
  },
  {
    label: 'Legal',
    path: '/cms/legal',
    type: 'legal',
    fixedKeys: LEGAL_DOCUMENT_KINDS,
    noun: 'document',
    description:
      'Terms, privacy, community guidelines and safety policies (§35 row 3): one document per kind, platform-wide (PRD §12 q726). Every published version is kept, and a version marked as requiring acceptance asks every account to accept it again — nothing is blocked while they have not (q728).',
  },
  {
    label: 'Navigation',
    path: '/cms/navigation',
    type: 'nav_menu',
    fixedKeys: CMS_NAV_MENUS,
    noun: 'menu',
    description:
      'The web, mobile and footer menus (§35 row 5). "Logged-out, member, organizer and Pro" menus are not four menus: each item carries a visibility rule over audience, user type, role, plan, country, flag and platform (PRD §12 q733). A menu never published leaves the built-in links in place.',
  },
  {
    label: 'SEO',
    path: '/cms/seo',
    type: 'seo',
    noun: 'entry',
    description:
      'Title, description and indexing for a path no page owns — the home page, search (§35 row 3). A CMS page carries its own SEO fields in its editor.',
  },
];

/** Notifications ▸ Campaigns: the in-app half of §35 row 6. */
export const CMS_CAMPAIGNS: CmsConsole = {
  label: 'Campaigns',
  path: '/notifications/campaigns',
  type: 'announcement',
  noun: 'announcement',
  description:
    'In-app announcements and seasonal campaigns (§35 row 6): a banner every surface draws for the viewers its visibility rule matches, inside its window. A viewer dismisses one per version, so an edit shows again.',
};

/** Every console that edits documents, Campaigns included. */
export const CMS_EDITING_CONSOLES: readonly CmsConsole[] = [...CMS_CONSOLES, CMS_CAMPAIGNS];

export const CMS_LOCALIZATION_PATH = '/cms/localization';

/** Where the content catalogues are translated, one row per language (P18). */
export const CATALOG_SCREENS = [
  { label: 'Profiles ▸ Prompts/Opening Moves', path: '/profiles/prompts-opening-moves' },
  { label: 'Dating ▸ Travel/Snooze/Incognito', path: '/dating/travel-snooze-incognito' },
  { label: 'Trust & Safety ▸ Reports', path: '/trust-safety/reports' },
] as const;

/** The console a node's final segment names, or `undefined`. */
export function cmsConsoleAt(path: string): CmsConsole | undefined {
  return CMS_EDITING_CONSOLES.find((entry) => entry.path === path);
}

/** The console that owns a document, from its type and draft kind. */
export function cmsConsoleOf(
  type: CmsDocumentType,
  kind: CmsDocumentKind | null,
): CmsConsole | undefined {
  return CMS_EDITING_CONSOLES.find(
    (entry) =>
      entry.type === type &&
      (entry.kinds === undefined || (kind !== null && entry.kinds.includes(kind))),
  );
}

export function cmsDocumentPath(entry: CmsConsole, id: string): string {
  return `${entry.path}/${id}`;
}

export function cmsNewPath(entry: CmsConsole): string {
  return `${entry.path}/new`;
}

/* ------------------------------------------------------------------ labels */

export const CMS_STATUS_LABELS: Readonly<Record<CmsDocumentStatus, string>> = {
  draft: 'Draft — never published',
  published: 'Live',
  unpublished: 'Unpublished',
};

export const CMS_KIND_LABELS: Readonly<Record<CmsDocumentKind, string>> = {
  landing: 'Landing page',
  faq: 'FAQ',
  help: 'Help centre',
  about: 'About',
  careers: 'Careers',
  blog: 'Blog',
  contact: 'Contact',
  hero: 'Hero',
  heading: 'Heading',
  section: 'Section',
  featured_categories: 'Featured categories',
  featured_businesses: 'Featured businesses',
  featured_products: 'Featured products',
  featured_events: 'Featured events',
  featured_groups: 'Featured groups',
  featured_cities: 'Featured cities',
  hot_new: 'Hot & New',
  collections: 'Collections',
  city_guides: 'City guides',
  stories: 'Editorial stories',
  banner: 'Banner',
  testimonials: 'Testimonials',
};

export const CMS_KEY_LABELS: Readonly<Record<string, string>> = {
  terms: 'Terms of service',
  privacy: 'Privacy policy',
  community_guidelines: 'Community guidelines',
  safety_policy: 'Safety policy',
  web: 'Web header',
  mobile: 'Mobile app',
  footer: 'Footer',
};

/** What the key field is called on the "new" form, per type. */
export const CMS_KEY_HINTS: Readonly<Record<CmsDocumentType, string>> = {
  page: 'Slug — lower-case words joined by hyphens. The page is served at /p/<slug>.',
  legal: 'Which legal document.',
  home_section: 'Slug — lower-case words joined by hyphens. It names the band everywhere.',
  nav_menu: 'Which menu.',
  announcement: 'Slug — lower-case words joined by hyphens. A dismissal is remembered per slug.',
  seo: 'The path, beginning with "/" — for example / or /search.',
};

/**
 * What is live, in words. An unpublished document has no `publishedVersion`
 * (taking it down clears the live columns) but it does have revisions, so
 * "never published" would be false for it.
 */
export function liveSentence(
  detail: Pick<
    CmsDocumentDetail,
    'status' | 'publishedVersion' | 'hasUnpublishedChanges' | 'revisions'
  >,
): string {
  if (detail.status === 'published' && detail.publishedVersion !== null) {
    return `Live: version ${String(detail.publishedVersion)}${
      detail.hasUnpublishedChanges ? ' — the draft below differs.' : ', same as the draft.'
    }`;
  }
  const last = detail.revisions[0]?.version;
  if (detail.status === 'unpublished' || last !== undefined) {
    return last === undefined
      ? 'Taken down; nothing is live.'
      : `Taken down; nothing is live. Version ${String(last)} was the last published.`;
  }
  return 'Never published.';
}

/* -------------------------------------------------------------- outcomes */

/** What a redirect after a write lands with. A closed list the page reads back (P52). */
export const CMS_OUTCOMES = [
  'created',
  'saved',
  'published',
  'unpublished',
  'restored',
  'deleted',
] as const;
export type CmsOutcome = (typeof CMS_OUTCOMES)[number];

export function toCmsOutcome(value: unknown): CmsOutcome | undefined {
  return typeof value === 'string' && (CMS_OUTCOMES as readonly string[]).includes(value)
    ? (value as CmsOutcome)
    : undefined;
}

export const CMS_OUTCOME_COPY: Readonly<Record<CmsOutcome, string>> = {
  created: 'The draft was created. Nothing is live until it is published.',
  saved: 'The draft was saved. What is live has not changed.',
  published: 'Published. Every consumer-web server has been told to drop its cached copy.',
  unpublished: 'Taken down. Its revisions are kept.',
  restored: 'The revision was copied into the draft. Publish it to make it live.',
  deleted: 'The draft was deleted.',
};

/** The editor's intents: one form, one action, the pressed button decides. */
export const CMS_INTENTS = ['save', 'publish', 'unpublish', 'delete', 'restore'] as const;
export type CmsIntent = (typeof CMS_INTENTS)[number];

/* -------------------------------------------------------------- starters */

/**
 * The smallest valid draft of each type, for the "new" form: a key, a
 * language and a title (and, for an announcement, its message) are all a
 * create asks, and the rest is edited on the document's own page — where its
 * image picker has a document to upload against (the `cms` media owner is the
 * document, P52's create-then-save).
 */
export function cmsStarterBody(
  type: CmsDocumentType,
  input: {
    readonly kind?: CmsDocumentKind | undefined;
    readonly locale: string;
    readonly title: string;
    readonly message?: string | undefined;
  },
): unknown {
  const seo = { title: null, description: null };
  const { locale, title } = input;
  switch (type) {
    case 'page': {
      return {
        kind: input.kind,
        locales: { [locale]: { title, summary: null, blocks: [], seo } },
        ogMediaId: null,
        noindex: false,
      };
    }
    case 'legal': {
      return {
        locales: { [locale]: { title, blocks: [], seo, changeSummary: null } },
        requiresAcceptance: false,
      };
    }
    case 'home_section': {
      return {
        kind: input.kind,
        region: 'global',
        afterPosition: 0,
        startsAt: null,
        endsAt: null,
        locales: { [locale]: { title, subtitle: null } },
        mediaId: null,
        href: null,
        items: [],
      };
    }
    case 'nav_menu': {
      return { items: [] };
    }
    case 'announcement': {
      return {
        tone: 'info',
        startsAt: null,
        endsAt: null,
        locales: { [locale]: { title, body: input.message ?? '', ctaLabel: null } },
        href: null,
        dismissible: true,
        visibility: CMS_VISIBLE_TO_ANYONE,
      };
    }
    case 'seo': {
      return {
        locales: { [locale]: { title, description: null } },
        ogMediaId: null,
        noindex: false,
      };
    }
  }
}

/** Does a starter need a title? A menu starts empty. */
export function cmsStarterNeedsTitle(type: CmsDocumentType): boolean {
  return type !== 'nav_menu';
}

/* ---------------------------------------------------------- field errors */

/**
 * The API names a body's fields two ways: a save's 422 prefixes them with
 * `draft.` (`draft.items.2.labels`), a publish's `missing_default_locale`
 * does not (`items.2.labels`). The editor keys its rows on the body's own
 * paths, so both reach it without the prefix.
 */
export function cmsBodyPath(field: string): string {
  return field.startsWith('draft.') ? field.slice('draft.'.length) : field === 'draft' ? '' : field;
}

/** The errors at `path` or anywhere under it — what one row of the editor shows. */
export function cmsErrorsUnder(errors: readonly FieldError[], path: string): readonly FieldError[] {
  return errors.filter(
    (error) => error.path === path || (path === '' ? true : error.path.startsWith(`${path}.`)),
  );
}

/** The error exactly at `path`, for one control. */
export function cmsErrorAt(errors: readonly FieldError[], path: string): string | undefined {
  return errors.find((error) => error.path === path)?.message;
}

/** Validate a body the editor holds with the schema the API applies. */
export function cmsValidateBody(
  type: CmsDocumentType,
  body: unknown,
):
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly errors: FieldError[] } {
  const parsed = CMS_BODY_SCHEMAS[type].safeParse(body);
  if (parsed.success) return { ok: true, body: parsed.data };
  return { ok: false, errors: fieldErrorsFromZod(parsed.error) };
}
