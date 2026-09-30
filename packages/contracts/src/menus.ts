/**
 * Menus, Menu Vision and ordering — `RST-3` (feature map §22 row 5, §39 row
 * "transaction commissions … food ordering/delivery"; P98a, ADR-132).
 *
 * > "Menu & ordering: menu URL, categories, items, prices, popular dishes, dish
 * > photos, Menu Vision, order online, delivery/takeout/catering, dietary
 * > attributes"
 *
 * ## A menu is not the product catalogue
 *
 * `products` (P20) is what the masonry and Theme search sell; a dish is priced
 * per menu, archived with its section and never a card on the home feed. So a
 * menu is its own three levels — menu → section ("categories") → item — in the
 * restaurant module, and §33's Popular Offerings keep reading `products` (PRD
 * §12 q591 stays open on whether they should read a menu too; q881).
 *
 * ## Money
 *
 * Every price is integer minor units of the **menu's** currency, fixed when the
 * menu is created, and `null` for a dish printed without one ("market price").
 * A printed price from Menu Vision is parsed by {@link parsePrintedPrice}, on
 * the server, never trusted as a number from a model.
 *
 * ## Ordering is somebody else's checkout
 *
 * JEIGER takes no food order itself. A business links a delivery, takeout or
 * catering provider; the Order button asks JEIGER for a **referral**, which is
 * what lets a provider that reports its orders back credit JEIGER with the one
 * that came from here — and that credit is the commission (`commission_ordering`,
 * a `fee_schedule` stream). `direct`, the business's own ordering page, is the
 * only provider that ships and it reports nothing, so it earns nothing (q883).
 */

import { z } from 'zod';

import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';
import { currencyExponent } from './store-billing.js';
import { TaxonomyKeySchema } from './taxonomy.js';
import { MediaViewSchema } from './media.js';

/*
 * ---------------------------------------------------------------------------
 * Limits
 * ---------------------------------------------------------------------------
 */

/** How many active menus one business keeps (lunch, dinner, drinks, catering…). */
export const MENU_MAX_MENUS = 20;
/** How many active sections and dishes one menu holds. */
export const MENU_MAX_SECTIONS = 60;
export const MENU_MAX_ITEMS = 800;
/** How many photographs one dish carries. */
export const MENU_ITEM_MAX_PHOTOS = 6;
/** How many dietary marks one dish carries. */
export const MENU_ITEM_MAX_DIETARY = 12;
/** The most sections and items a Menu Vision draft may hold — one photograph's worth, generously. */
export const MENU_DRAFT_MAX_SECTIONS = 40;
export const MENU_DRAFT_MAX_ITEMS = 400;
/** The dearest dish a menu may list, in major units — a typo guard, not a policy. */
const MAX_MENU_PRICE_MINOR = 100_000_000;

export const MENU_STATUSES = ['active', 'archived'] as const;
export const MenuStatusSchema = z.enum(MENU_STATUSES);
export type MenuStatus = z.infer<typeof MenuStatusSchema>;

const NameSchema = z.string().trim().min(1).max(120);
const DescriptionSchema = z.string().trim().min(1).max(1_000).nullable().default(null);
const PositionSchema = z.int().min(0).max(10_000).default(0);
const PriceMinorSchema = MinorUnitsSchema.min(0).max(MAX_MENU_PRICE_MINOR);

/*
 * ---------------------------------------------------------------------------
 * Writes — the dashboard's menu manager
 * ---------------------------------------------------------------------------
 */

export const MenuCreateSchema = z
  .object({
    name: NameSchema,
    description: DescriptionSchema,
    /** Every price on the menu is in this, and it never changes afterwards. */
    currency: CurrencyCodeSchema,
    position: PositionSchema,
  })
  .strict();
export type MenuCreate = z.infer<typeof MenuCreateSchema>;

/** A menu's currency is not here: re-denominating every price is a new menu. */
export const MenuUpdateSchema = MenuCreateSchema.omit({ currency: true }).strict();
export type MenuUpdate = z.infer<typeof MenuUpdateSchema>;

export const MenuSectionWriteSchema = z
  .object({
    name: NameSchema,
    description: DescriptionSchema,
    position: PositionSchema,
  })
  .strict();
export type MenuSectionWrite = z.infer<typeof MenuSectionWriteSchema>;

const uniqueList = <T extends z.ZodType<string>>(item: T, max: number) =>
  z
    .array(item)
    .max(max)
    .refine((values) => new Set(values).size === values.length, {
      message: 'A value is listed twice.',
    });

export const MenuItemWriteSchema = z
  .object({
    name: NameSchema,
    description: DescriptionSchema,
    /** Minor units of the menu's currency; `null` for a dish printed without a price. */
    priceMinor: PriceMinorSchema.nullable().default(null),
    /**
     * Keys of the attributes an administrator catalogued in the taxonomy's
     * `dietary` group (`TAX-3`; q885). Checked against the catalogue in the
     * service — a key nobody catalogued is refused, not stored.
     */
    dietary: uniqueList(TaxonomyKeySchema, MENU_ITEM_MAX_DIETARY).default([]),
    /** §22 "popular dishes": the restaurant's own mark (q881). */
    popular: z.boolean().default(false),
    /** Media the business owns, in display order (`MED-1`). */
    photoIds: uniqueList(IdSchema, MENU_ITEM_MAX_PHOTOS).default([]),
    /** Off: shown as unavailable today rather than removed. */
    available: z.boolean().default(true),
    position: PositionSchema,
  })
  .strict();
export type MenuItemWrite = z.infer<typeof MenuItemWriteSchema>;

/*
 * ---------------------------------------------------------------------------
 * Views
 * ---------------------------------------------------------------------------
 */

export const MenuItemSchema = z
  .object({
    id: IdSchema,
    sectionId: IdSchema,
    name: z.string(),
    description: z.string().nullable(),
    priceMinor: MinorUnitsSchema.nullable(),
    dietary: z.array(z.string()),
    popular: z.boolean(),
    photoIds: z.array(IdSchema),
    available: z.boolean(),
    position: z.int(),
  })
  .strict();
export type MenuItem = z.infer<typeof MenuItemSchema>;

export const MenuSectionSchema = z
  .object({
    id: IdSchema,
    menuId: IdSchema,
    name: z.string(),
    description: z.string().nullable(),
    position: z.int(),
    items: z.array(MenuItemSchema),
  })
  .strict();
export type MenuSection = z.infer<typeof MenuSectionSchema>;

/** One active menu as its manager reads it: every active section and item. */
export const MenuSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    name: z.string(),
    description: z.string().nullable(),
    currency: CurrencyCodeSchema,
    position: z.int(),
    sections: z.array(MenuSectionSchema),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Menu = z.infer<typeof MenuSchema>;

export const MenuListSchema = z.object({ menus: z.array(MenuSchema) }).strict();
export type MenuList = z.infer<typeof MenuListSchema>;

/**
 * A dish as the public reads it: photos resolved, and only the **approved**
 * ones (`MEDIA_CARDS`) — an id the owner chose that moderation has not passed
 * is simply absent.
 */
export const PublicMenuItemSchema = MenuItemSchema.omit({ photoIds: true, sectionId: true })
  .extend({ photos: z.array(MediaViewSchema) })
  .strict();
export type PublicMenuItem = z.infer<typeof PublicMenuItemSchema>;

export const PublicMenuSectionSchema = MenuSectionSchema.omit({ items: true, menuId: true })
  .extend({ items: z.array(PublicMenuItemSchema) })
  .strict();
export type PublicMenuSection = z.infer<typeof PublicMenuSectionSchema>;

export const PublicMenuSchema = MenuSchema.omit({ sections: true, businessId: true })
  .extend({ sections: z.array(PublicMenuSectionSchema) })
  .strict();
export type PublicMenu = z.infer<typeof PublicMenuSchema>;

export const PublicMenuListSchema = z.object({ menus: z.array(PublicMenuSchema) }).strict();
export type PublicMenuList = z.infer<typeof PublicMenuListSchema>;

/*
 * ---------------------------------------------------------------------------
 * Dietary marks — the taxonomy's vocabulary, read one way everywhere
 * ---------------------------------------------------------------------------
 */

/** The taxonomy group whose active attributes are the marks a dish may carry (q885). */
export const DIETARY_GROUP_KEY = 'dietary';

export interface DietaryMark {
  readonly key: string;
  readonly label: string;
}

/** The slice of `GET /taxonomy/attributes` (`AttributeGroupWithAttributes`) this reads. */
export interface DietaryTreeGroup {
  readonly key: string;
  readonly status: string;
  readonly attributes: readonly {
    readonly key: string;
    readonly label: string;
    readonly status: string;
    readonly position: number;
  }[];
}

/**
 * The catalogued dietary marks — the active attributes of the active
 * `dietary` group, in the administrator's order.
 *
 * One reading for the service's check, the dashboard's boxes, and the guest's
 * labels on the web and the phone (P98c): a retired mark still stored on a
 * dish is **not** in this list, so a guest never reads a mark the platform no
 * longer stands behind, and the dashboard shows it ticked so a save drops it.
 */
export function dietaryMarksOf(tree: readonly DietaryTreeGroup[]): readonly DietaryMark[] {
  const group = tree.find(
    (candidate) => candidate.key === DIETARY_GROUP_KEY && candidate.status === 'active',
  );
  // `.sort()` on the array `.filter()` just made, not `.toSorted()`: the phone
  // runs this on Hermes, which has no ES2023 change-by-copy methods (q856).
  const active = (group?.attributes ?? []).filter((attribute) => attribute.status === 'active');
  active.sort((a, b) => a.position - b.position);
  return active.map((attribute) => ({ key: attribute.key, label: attribute.label }));
}

/**
 * A dish's marks as a guest reads them: the catalogue's labels, in the
 * catalogue's order, and nothing the catalogue no longer lists.
 */
export function dietaryLabelsFor(
  dish: { readonly dietary: readonly string[] },
  marks: readonly DietaryMark[],
): readonly string[] {
  const carried = new Set(dish.dietary);
  return marks.filter((mark) => carried.has(mark.key)).map((mark) => mark.label);
}

/*
 * ---------------------------------------------------------------------------
 * Menu Vision — a photograph of a menu, read into a draft a person reviews
 * ---------------------------------------------------------------------------
 */

/**
 * What the model is asked to answer (the `menu.vision_prompt_key` prompt's
 * contract). **Not** `.strict()`: a model that adds a key is not wrong about
 * the menu, and the extra key is dropped. The price is the text as printed —
 * {@link parsePrintedPrice} decides what it is worth.
 */
export const MenuVisionOutputSchema = z.object({
  name: z.string().trim().min(1).max(120).nullish(),
  sections: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        description: z.string().trim().max(1_000).nullish(),
        items: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(120),
              description: z.string().trim().max(1_000).nullish(),
              price: z.string().trim().max(40).nullish(),
              dietary: z.array(z.string().trim().max(80)).max(MENU_ITEM_MAX_DIETARY).nullish(),
            }),
          )
          .max(MENU_DRAFT_MAX_ITEMS),
      }),
    )
    .min(1)
    .max(MENU_DRAFT_MAX_SECTIONS),
});
export type MenuVisionOutput = z.infer<typeof MenuVisionOutputSchema>;

export const MenuDraftItemSchema = z
  .object({
    name: NameSchema,
    description: DescriptionSchema,
    priceMinor: PriceMinorSchema.nullable().default(null),
    dietary: uniqueList(TaxonomyKeySchema, MENU_ITEM_MAX_DIETARY).default([]),
  })
  .strict();
export type MenuDraftItem = z.infer<typeof MenuDraftItemSchema>;

/**
 * A draft menu: what Menu Vision read, and — edited — what the reviewer
 * applies. The same schema both ways, so an edit can never write a shape the
 * import could not have produced.
 */
export const MenuDraftSchema = z
  .object({
    name: NameSchema,
    description: DescriptionSchema,
    sections: z
      .array(
        z
          .object({
            name: NameSchema,
            description: DescriptionSchema,
            items: z.array(MenuDraftItemSchema).max(MENU_DRAFT_MAX_ITEMS),
          })
          .strict(),
      )
      .min(1)
      .max(MENU_DRAFT_MAX_SECTIONS),
  })
  .strict()
  .refine(
    (draft) =>
      draft.sections.reduce((sum, section) => sum + section.items.length, 0) <=
      MENU_DRAFT_MAX_ITEMS,
    { message: `A menu draft holds at most ${MENU_DRAFT_MAX_ITEMS} items.`, path: ['sections'] },
  );
export type MenuDraft = z.infer<typeof MenuDraftSchema>;

export const MenuImportCreateSchema = z
  .object({
    /** A photograph the business uploaded to its own gallery. */
    mediaId: IdSchema,
    /** The currency the photographed prices are in; the applied menu's. */
    currency: CurrencyCodeSchema,
  })
  .strict();
export type MenuImportCreate = z.infer<typeof MenuImportCreateSchema>;

export const MENU_IMPORT_STATUSES = ['draft', 'applied', 'discarded'] as const;
export const MenuImportStatusSchema = z.enum(MENU_IMPORT_STATUSES);
export type MenuImportStatus = z.infer<typeof MenuImportStatusSchema>;

export const MenuImportSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    mediaId: IdSchema,
    currency: CurrencyCodeSchema,
    status: MenuImportStatusSchema,
    draft: MenuDraftSchema,
    /** Dietary words the model read that no catalogued key matched — shown, never stored on a dish. */
    unmatchedDietary: z.array(z.string()),
    appliedMenuId: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type MenuImport = z.infer<typeof MenuImportSchema>;

/** How many open drafts the menu manager lists — newest first; an older one is still read by id. */
export const MENU_OPEN_DRAFTS_MAX = 20;

/**
 * The drafts still waiting for a reviewer (P98b): without this read, a draft
 * somebody navigated away from could only be found again by its id.
 */
export const MenuImportListSchema = z
  .object({ imports: z.array(MenuImportSchema).max(MENU_OPEN_DRAFTS_MAX) })
  .strict();
export type MenuImportList = z.infer<typeof MenuImportListSchema>;

/**
 * A price as printed on a menu, in minor units of `currency` — or `null` when
 * the text is not one amount ("market price", "12/18", "from 9").
 *
 * Accepts a currency symbol or code around the number, spaces, and either `.`
 * or `,` as the decimal separator when it is followed by no more digits than
 * the currency has. A thousands separator is refused rather than guessed: in
 * "1,250" the comma is a decimal point in half the world, and a dish priced a
 * thousand times too high is worse than a dish with no price, which the
 * reviewer fills in.
 */
export function parsePrintedPrice(
  text: string | null | undefined,
  currency: string,
): number | null {
  if (text === null || text === undefined) return null;
  const exponent = currencyExponent(currency);
  const bare = text.replace(/[\s\p{Sc}]/gu, '').replace(/^[A-Za-z]{1,3}|[A-Za-z]{1,3}$/gu, '');
  /*
   * Nine whole digits: a zero-decimal currency (JPY, VND, KRW) prices a
   * catering menu in the millions, and every amount this reads is still held
   * to `MAX_MENU_PRICE_MINOR` below — so a stored price always reads back
   * (P98b found a ₫12,000,000 dish its own form could not re-read at seven).
   */
  const match = /^(\d{1,9})(?:[.,](\d+))?$/u.exec(bare);
  if (match === null) return null;
  const whole = Number(match[1]);
  const fraction = match[2] ?? '';
  if (fraction.length > exponent) return null;
  const minor = whole * 10 ** exponent + Number(fraction.padEnd(exponent, '0') || '0');
  return minor <= MAX_MENU_PRICE_MINOR ? minor : null;
}

/*
 * ---------------------------------------------------------------------------
 * Ordering — links, referrals, and what a provider reports back
 * ---------------------------------------------------------------------------
 */

/** §22 "delivery/takeout/catering". */
export const ORDERING_MODES = ['delivery', 'takeout', 'catering'] as const;
export const OrderingModeSchema = z.enum(ORDERING_MODES);
export type OrderingMode = z.infer<typeof OrderingModeSchema>;

/** A provider adapter's key — the `reservation.partner_providers` shape. */
export const OrderingProviderKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/u);
export type OrderingProviderKey = z.infer<typeof OrderingProviderKeySchema>;

/** The business's own ordering page. Reports no orders, so earns no commission (q883). */
export const DIRECT_ORDERING_PROVIDER = 'direct';

export const OrderingLinkWriteSchema = z
  .object({
    provider: OrderingProviderKeySchema,
    mode: OrderingModeSchema,
    /**
     * What the provider knows this restaurant by — for `direct`, the https
     * address of its ordering page. The adapter says what is valid.
     */
    externalRef: z.string().trim().min(1).max(500),
  })
  .strict();
export type OrderingLinkWrite = z.infer<typeof OrderingLinkWriteSchema>;

export const OrderingLinkSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    provider: OrderingProviderKeySchema,
    mode: OrderingModeSchema,
    externalRef: z.string(),
    /** The provider is still registered and switched on in `ordering.providers`. */
    available: z.boolean(),
    /** The provider reports orders back, so an order from JEIGER can earn a commission. */
    reportsOrders: z.boolean(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type OrderingLink = z.infer<typeof OrderingLinkSchema>;

export const OrderingLinkListSchema = z
  .object({
    links: z.array(OrderingLinkSchema),
    /** The providers a link may name today. */
    providers: z.array(
      z
        .object({
          key: OrderingProviderKeySchema,
          modes: z.array(OrderingModeSchema),
          reportsOrders: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();
export type OrderingLinkList = z.infer<typeof OrderingLinkListSchema>;

/** What the listing's Order button offers — never the provider's reference. */
export const PublicOrderingSchema = z
  .object({
    options: z.array(
      z
        .object({ linkId: IdSchema, provider: OrderingProviderKeySchema, mode: OrderingModeSchema })
        .strict(),
    ),
  })
  .strict();
export type PublicOrdering = z.infer<typeof PublicOrderingSchema>;

/**
 * Where an Order tap came from — §39's "attribution (originating surface)". A
 * subset of `COMMERCE_SURFACES`: the surfaces a listing's actions render on,
 * and the only ones the public referral route accepts.
 */
export const ORDER_TAP_SURFACES = ['business_page', 'search', 'product_page'] as const;
export const OrderTapSurfaceSchema = z.enum(ORDER_TAP_SURFACES);
export type OrderTapSurface = z.infer<typeof OrderTapSurfaceSchema>;

/**
 * Every surface a referral records: the taps, and `phone` — P99b's Host mode
 * texting a caller the ordering link (feature map §23 "takeout link"). A phone
 * call is not a `COMMERCE_SURFACES` value (nobody was on a screen), so the
 * ledger records a phone referral's order as `system`
 * ({@link ledgerSurfaceOfReferral}); `restaurant_orders.surface` keeps `phone`.
 */
export const ORDER_REFERRAL_SURFACES = [...ORDER_TAP_SURFACES, 'phone'] as const;
export const OrderReferralSurfaceSchema = z.enum(ORDER_REFERRAL_SURFACES);
export type OrderReferralSurface = z.infer<typeof OrderReferralSurfaceSchema>;

/** The `COMMERCE_SURFACES` value a referral's order is recorded under in the ledger. */
export function ledgerSurfaceOfReferral(surface: OrderReferralSurface): OrderTapSurface | 'system' {
  return surface === 'phone' ? 'system' : surface;
}

export const OrderReferralCreateSchema = z
  .object({
    linkId: IdSchema,
    surface: OrderTapSurfaceSchema.default('business_page'),
  })
  .strict();
export type OrderReferralCreate = z.infer<typeof OrderReferralCreateSchema>;

export const OrderReferralSchema = z
  .object({
    /** The reference a reporting provider hands back with the order. */
    referralId: IdSchema,
    /** Where to send the guest. */
    url: z.url({ protocol: /^https$/u }),
  })
  .strict();
export type OrderReferral = z.infer<typeof OrderReferralSchema>;

export const ORDER_EVENT_STATUSES = ['completed', 'cancelled'] as const;
export const OrderEventStatusSchema = z.enum(ORDER_EVENT_STATUSES);
export type OrderEventStatus = z.infer<typeof OrderEventStatusSchema>;

/**
 * One order as a provider reports it, **after** its adapter verified the
 * callback. `reference` is the referral id JEIGER handed it, or `null` for an
 * order that did not come from here — which earns nothing.
 */
export const OrderingCallbackEventSchema = z
  .object({
    providerOrderId: z.string().trim().min(1).max(200),
    reference: IdSchema.nullable(),
    status: OrderEventStatusSchema,
    /** The food, before delivery fees, tips and tax — what the commission is a share of. */
    subtotalMinor: MinorUnitsSchema.min(0),
    currency: CurrencyCodeSchema,
    occurredAt: IsoDateTimeSchema,
  })
  .strict();
export type OrderingCallbackEvent = z.infer<typeof OrderingCallbackEventSchema>;
