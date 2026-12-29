/**
 * Enterprise advertising — an organization as an advertiser, the enterprise
 * contract manager and its invoicing terms, and the enterprise placements
 * (P101c · `ADS-3`, `ADS-1`; feature map §26 row 4, §27 row 1 "brand &
 * location ads", §39 "Enterprise / branded profiles & enterprise ads";
 * ADR-143).
 *
 * ## The shape, in one paragraph
 *
 * An administrator **offers** a contract to an organization (feature map §39:
 * "enterprise contract manager, custom pricing, invoicing terms"). Its lines
 * name a product, how it is priced (`cpm`, `cpc` or a flat monthly fee), the
 * price, a daily cap for the metered ones and the locations it covers. The
 * organization's **billing member** (`permission.billing.manage` at the
 * organization) accepts it, which is the consent to be charged off-session.
 * Then the organization's people build campaigns of kind `enterprise` — a
 * Showcase or a Spotlight — reviewed like any creative and served, labelled and
 * charged exactly as the line says. An Enhanced Profile has no campaign: it is
 * a line, and what it buys is that the covered locations' own pages carry no
 * other advertiser's units. Every campaign under one line draws on the line's
 * one daily cap ("location campaigns from one budget").
 *
 * ## What is a placeholder
 *
 * Display, video, CTV and audio are catalogued so the console can name them,
 * and serve nothing: no surface draws them and no adapter sends them anywhere.
 * A contract line for one is refused, because a line is something that will
 * be invoiced, and charging for a placement that cannot run is the one thing a
 * catalogue entry must never make possible (PRD §12 q974).
 */

import { z } from 'zod';
import { AdCtaSchema } from './ad-tracking.js';
import {
  AD_ENTERPRISE_CAMPAIGN_PRODUCTS,
  AdEnterpriseCampaignProductSchema,
  AdInvoiceStatusSchema,
  AdObjectiveSchema,
  type AdEnterpriseCampaignProduct,
  type AdPlacement,
  type AdSubjectType,
} from './ads.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';
import { isTimeZone, isoToZonedLocal, zonedLocalToIso } from './zoned-time.js';

/*
 * ---------------------------------------------------------------------------
 * The product catalogue
 * ---------------------------------------------------------------------------
 */

/** Feature map §26 row 4's placements, in its order. */
export const ENTERPRISE_AD_PRODUCTS = [
  'enhanced_profile',
  'showcase',
  'spotlight',
  'display',
  'video',
  'ctv',
  'audio',
] as const;
export const EnterpriseAdProductSchema = z.enum(ENTERPRISE_AD_PRODUCTS);
export type EnterpriseAdProduct = z.infer<typeof EnterpriseAdProductSchema>;

/** How a contract line is charged. */
export const ENTERPRISE_PRICING_MODELS = ['cpm', 'cpc', 'flat_monthly'] as const;
export const EnterprisePricingSchema = z.enum(ENTERPRISE_PRICING_MODELS);
export type EnterprisePricing = z.infer<typeof EnterprisePricingSchema>;

/**
 * What a product does when it is served.
 *
 * - `unit` — a sponsored unit in a placement, drawn with the "Sponsored" label
 *   every unit carries (`AdUnitSchema.sponsored` is the literal `true`);
 * - `suppression` — no unit at all: the covered locations' own pages serve no
 *   **other** advertiser's units (Enhanced Profile);
 * - `none` — a placeholder. Nothing is served and nothing can be sold.
 */
export type EnterpriseServing = 'unit' | 'suppression' | 'none';

export interface EnterpriseAdProductRule {
  readonly serving: EnterpriseServing;
  /** The placement it occupies or treats; `null` for a placeholder. */
  readonly placement: AdPlacement | null;
  /** What a campaign of this product may promote. Empty: no campaign (a line alone). */
  readonly subjects: readonly AdSubjectType[];
  /** How a line of it may be priced. Empty: it cannot be sold. */
  readonly pricing: readonly EnterprisePricing[];
}

/**
 * The catalogue. Each entry is the least that makes the name mean something on
 * JEIGER's surfaces (PRD §12 q972–q974):
 *
 * - **Enhanced Profile** treats the listing's own page — the product feed
 *   placement, the one ad slot a listing's page carries (q837). Flat monthly:
 *   it is a page treatment, not a stream of events to meter.
 * - **Showcase** is the brand unit in search: it names the organization and is
 *   drawn as whichever of its active locations the search is about (a brand
 *   campaign across its locations), or one location (a location campaign).
 * - **Spotlight** is a location's product at the head of the home masonry. It
 *   is not P68's dating Spotlight, which stays a wallet consumable (q502).
 */
export const ENTERPRISE_AD_PRODUCT_RULES: Readonly<
  Record<EnterpriseAdProduct, EnterpriseAdProductRule>
> = {
  enhanced_profile: {
    serving: 'suppression',
    placement: 'product_feed',
    subjects: [],
    pricing: ['flat_monthly'],
  },
  showcase: {
    serving: 'unit',
    placement: 'search',
    subjects: ['organization', 'business'],
    pricing: ['cpm', 'cpc', 'flat_monthly'],
  },
  spotlight: {
    serving: 'unit',
    placement: 'home_masonry',
    subjects: ['product'],
    pricing: ['cpm', 'cpc', 'flat_monthly'],
  },
  display: { serving: 'none', placement: null, subjects: [], pricing: [] },
  video: { serving: 'none', placement: null, subjects: [], pricing: [] },
  ctv: { serving: 'none', placement: null, subjects: [], pricing: [] },
  audio: { serving: 'none', placement: null, subjects: [], pricing: [] },
};

/** Whether anything can be served, and therefore sold, for this product. */
export function enterpriseProductServes(product: EnterpriseAdProduct): boolean {
  return ENTERPRISE_AD_PRODUCT_RULES[product].serving !== 'none';
}

/**
 * The products a campaign is built for — every `unit` product. Declared in
 * `ads.ts` (`AdCampaignSchema` names it), and a test holds the two equal.
 */
export const ENTERPRISE_CAMPAIGN_PRODUCTS = AD_ENTERPRISE_CAMPAIGN_PRODUCTS;
export const EnterpriseCampaignProductSchema = AdEnterpriseCampaignProductSchema;
export type EnterpriseCampaignProduct = AdEnterpriseCampaignProduct;

/** The products a contract line may name: every one that serves. */
export const SELLABLE_ENTERPRISE_PRODUCTS = ENTERPRISE_AD_PRODUCTS.filter(enterpriseProductServes);

/*
 * ---------------------------------------------------------------------------
 * Contracts
 * ---------------------------------------------------------------------------
 */

export const AD_CONTRACT_STATUSES = ['offered', 'active', 'ended'] as const;
export const AdContractStatusSchema = z.enum(AD_CONTRACT_STATUSES);
export type AdContractStatus = z.infer<typeof AdContractStatusSchema>;

/** Who may move a contract. An administrator offers and ends; the billing member accepts. */
export const AD_CONTRACT_ACTORS = ['admin', 'billing_member', 'system'] as const;
export type AdContractActor = (typeof AD_CONTRACT_ACTORS)[number];

export const AD_CONTRACT_TRANSITIONS: Readonly<
  Record<AdContractStatus, Partial<Record<AdContractStatus, readonly AdContractActor[]>>>
> = {
  offered: { active: ['billing_member'], ended: ['admin'] },
  active: { ended: ['admin', 'system'] },
  ended: {},
};

export function canTransitionContract(
  from: AdContractStatus,
  to: AdContractStatus,
  actor: AdContractActor,
): boolean {
  return AD_CONTRACT_TRANSITIONS[from][to]?.includes(actor) ?? false;
}

/** The contract's billing standing, beside its status — an unpaid invoice is lifted by paying. */
export const AD_CONTRACT_BILLING_STATUSES = ['active', 'past_due'] as const;
export const AdContractBillingStatusSchema = z.enum(AD_CONTRACT_BILLING_STATUSES);
export type AdContractBillingStatus = z.infer<typeof AdContractBillingStatusSchema>;

/**
 * Feature map §39 "invoicing terms": how often spend is invoiced, and how long
 * after a period closes its invoice is charged. P79's self-serve advertiser is
 * `daily` with no terms; a contract may say `monthly`, net up to 90 days.
 */
export const AD_INVOICE_PERIODS = ['daily', 'monthly'] as const;
export const AdInvoicePeriodSchema = z.enum(AD_INVOICE_PERIODS);
export type AdInvoicePeriod = z.infer<typeof AdInvoicePeriodSchema>;

export const AD_CONTRACT_MAX_NET_DAYS = 90;
export const AD_CONTRACT_MAX_LINES = ENTERPRISE_AD_PRODUCTS.length;

const LocalDateSchema = z.iso.date();

/** One line as an administrator writes it. */
export const AdContractLineWriteSchema = z
  .object({
    product: EnterpriseAdProductSchema,
    pricing: EnterprisePricingSchema,
    priceMinor: MinorUnitsSchema.positive(),
    /** The most the line's campaigns spend in one local day. Metered lines only. */
    dailyCapMinor: MinorUnitsSchema.positive().nullish(),
    /** The organization's locations it covers. Empty: every active location. */
    locationIds: z.array(IdSchema).max(500).default([]),
  })
  .strict();
export type AdContractLineWrite = z.infer<typeof AdContractLineWriteSchema>;

/** Why a line cannot be sold, as `invalid` `fieldErrors` codes. */
export const AD_CONTRACT_LINE_PROBLEMS = [
  'no_adapter',
  'pricing_not_offered',
  'cap_required',
  'cap_not_metered',
  'duplicate_location',
] as const;
export type AdContractLineProblem = (typeof AD_CONTRACT_LINE_PROBLEMS)[number];

/** Every reason this line cannot be sold — empty when it can. */
export function contractLineProblems(
  line: Pick<AdContractLineWrite, 'product' | 'pricing' | 'dailyCapMinor' | 'locationIds'>,
): AdContractLineProblem[] {
  const rule = ENTERPRISE_AD_PRODUCT_RULES[line.product];
  if (rule.serving === 'none') return ['no_adapter'];
  const problems: AdContractLineProblem[] = [];
  if (!rule.pricing.includes(line.pricing)) problems.push('pricing_not_offered');
  const metered = line.pricing !== 'flat_monthly';
  if (metered && line.dailyCapMinor == null) problems.push('cap_required');
  if (!metered && line.dailyCapMinor != null) problems.push('cap_not_metered');
  if (new Set(line.locationIds).size !== line.locationIds.length)
    problems.push('duplicate_location');
  return problems;
}

/** The first day of a month, `YYYY-MM-01`. */
function isFirstOfMonth(date: string): boolean {
  return date.endsWith('-01');
}

/** Whether `date` is the last day of its month. */
function isLastOfMonth(date: string): boolean {
  return addDays(date, 1).endsWith('-01');
}

/** `YYYY-MM-DD` plus `days`, in the calendar (no zone involved). */
export function addDays(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/**
 * A contract as an administrator offers it. Its term is **whole months** —
 * from a first of the month to a last — so a flat monthly fee is never a
 * fraction of a month nobody wrote down how to prorate (q975).
 */
export const AdContractWriteSchema = z
  .object({
    organizationId: IdSchema,
    currency: CurrencyCodeSchema,
    /** The contract's clock: its days, its months, its due dates. */
    timezone: z.string().refine(isTimeZone, { message: 'An IANA time zone.' }),
    invoicePeriod: AdInvoicePeriodSchema,
    netDays: z.int().min(0).max(AD_CONTRACT_MAX_NET_DAYS),
    startsOn: LocalDateSchema.refine(isFirstOfMonth, {
      message: 'A contract starts on the first of a month.',
    }),
    endsOn: LocalDateSchema.refine(isLastOfMonth, {
      message: 'A contract ends on the last day of a month.',
    }).nullish(),
    note: z.string().trim().max(500).nullish(),
    lines: z.array(AdContractLineWriteSchema).min(1).max(AD_CONTRACT_MAX_LINES),
  })
  .strict()
  .refine((body) => body.endsOn == null || body.startsOn < body.endsOn, {
    message: 'A contract ends after it starts.',
    path: ['endsOn'],
  })
  .refine((body) => new Set(body.lines.map((line) => line.product)).size === body.lines.length, {
    message: 'A product is on two lines.',
    path: ['lines'],
  })
  .superRefine((body, context) => {
    body.lines.forEach((line, index) => {
      for (const problem of contractLineProblems(line)) {
        context.addIssue({ code: 'custom', message: problem, path: ['lines', index] });
      }
    });
  });
export type AdContractWrite = z.infer<typeof AdContractWriteSchema>;

export const AdContractEndSchema = z.object({ note: z.string().trim().min(1).max(500) }).strict();

export const AdContractLineSchema = z
  .object({
    id: IdSchema,
    product: EnterpriseAdProductSchema,
    pricing: EnterprisePricingSchema,
    priceMinor: MinorUnitsSchema,
    dailyCapMinor: MinorUnitsSchema.nullable(),
    locationIds: z.array(IdSchema),
  })
  .strict();
export type AdContractLine = z.infer<typeof AdContractLineSchema>;

export const AdContractSchema = z
  .object({
    id: IdSchema,
    organizationId: IdSchema,
    status: AdContractStatusSchema,
    billingStatus: AdContractBillingStatusSchema,
    currency: CurrencyCodeSchema,
    timezone: z.string(),
    invoicePeriod: AdInvoicePeriodSchema,
    netDays: z.int().nonnegative(),
    startsOn: LocalDateSchema,
    endsOn: LocalDateSchema.nullable(),
    note: z.string().nullable(),
    /** The billing member who accepted it, whose saved card pays. `null` until accepted. */
    billingUserId: IdSchema.nullable(),
    acceptedAt: IsoDateTimeSchema.nullable(),
    endedAt: IsoDateTimeSchema.nullable(),
    endNote: z.string().nullable(),
    lines: z.array(AdContractLineSchema),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type AdContract = z.infer<typeof AdContractSchema>;

/** An organization's invoice (`GET /organizations/:id/ads/invoices`). */
export const AdContractInvoiceSchema = z
  .object({
    id: IdSchema,
    organizationId: IdSchema,
    contractId: IdSchema,
    periodStart: LocalDateSchema,
    periodEnd: LocalDateSchema,
    amountMinor: MinorUnitsSchema,
    /** The flat monthly fees inside `amountMinor`. */
    feesMinor: MinorUnitsSchema,
    currency: CurrencyCodeSchema,
    status: AdInvoiceStatusSchema,
    /** When it is charged: the period's end plus the contract's net days. */
    dueAt: IsoDateTimeSchema.nullable(),
    transactionId: IdSchema.nullable(),
    attempts: z.int().nonnegative(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdContractInvoice = z.infer<typeof AdContractInvoiceSchema>;
export const AdContractInvoiceListSchema = z
  .object({ items: z.array(AdContractInvoiceSchema) })
  .strict();

export const AdContractListSchema = z.object({ items: z.array(AdContractSchema) }).strict();
export type AdContractList = z.infer<typeof AdContractListSchema>;

/**
 * `GET /admin/ads/contracts` — every organization's, a page at a time (P101j).
 * Its own schema: the organization's list is `.strict()` and would refuse
 * `total` (P51 — a strict schema nothing parses with has already drifted).
 */
export const AdContractPageSchema = z
  .object({ items: z.array(AdContractSchema), total: z.int().nonnegative() })
  .strict();
export type AdContractPage = z.infer<typeof AdContractPageSchema>;

export const EnterpriseAdProductCatalogueSchema = z
  .object({
    items: z.array(
      z
        .object({
          product: EnterpriseAdProductSchema,
          serving: z.enum(['unit', 'suppression', 'none']),
          placement: z.string().nullable(),
          subjects: z.array(z.string()),
          pricing: z.array(EnterprisePricingSchema),
        })
        .strict(),
    ),
  })
  .strict();
export type EnterpriseAdProductCatalogue = z.infer<typeof EnterpriseAdProductCatalogueSchema>;

/** The catalogue as the console reads it (`GET /admin/ads/enterprise-products`). */
export function enterpriseAdProductCatalogue(): EnterpriseAdProductCatalogue {
  return {
    items: ENTERPRISE_AD_PRODUCTS.map((product) => {
      const rule = ENTERPRISE_AD_PRODUCT_RULES[product];
      return {
        product,
        serving: rule.serving,
        placement: rule.placement,
        subjects: [...rule.subjects],
        pricing: [...rule.pricing],
      };
    }),
  };
}

/** Whether a line covers this listing. */
export function contractLineCovers(
  line: { readonly locationIds: readonly string[] },
  businessId: string,
): boolean {
  return line.locationIds.length === 0 || line.locationIds.includes(businessId);
}

/** Whether a contract is in force on this local day. */
export function contractInForce(
  contract: {
    readonly status: AdContractStatus;
    readonly startsOn: string;
    readonly endsOn: string | null;
  },
  localDay: string,
): boolean {
  return (
    contract.status === 'active' &&
    contract.startsOn <= localDay &&
    (contract.endsOn === null || localDay <= contract.endsOn)
  );
}

/*
 * ---------------------------------------------------------------------------
 * Invoicing terms
 * ---------------------------------------------------------------------------
 */

/** Today in the contract's zone. */
export function contractToday(now: Date, timezone: string): string {
  const zone = isTimeZone(timezone) ? timezone : 'UTC';
  return isoToZonedLocal(now.toISOString(), zone)?.date ?? now.toISOString().slice(0, 10);
}

/**
 * The first local day that is **not** yet billable: spend on every earlier
 * day is invoiced. Daily invoicing bills every completed day; monthly bills
 * every day of a completed month.
 */
export function contractBillableBefore(period: AdInvoicePeriod, today: string): string {
  return period === 'daily' ? today : `${today.slice(0, 7)}-01`;
}

/**
 * The months of the contract's term that have ended by `today`, as `YYYY-MM`
 * — the months a flat monthly fee is owed for (q975). A month is owed once it
 * has ended, whatever the line served in it: a flat fee buys the placement,
 * not its traffic.
 */
export function completedContractMonths(
  startsOn: string,
  endsOn: string | null,
  today: string,
): string[] {
  const months: string[] = [];
  const current = today.slice(0, 7);
  // The last month owed: the one before today's, or the term's last, whichever is earlier.
  const until = endsOn === null || endsOn.slice(0, 7) >= current ? null : endsOn.slice(0, 7);
  for (let month = startsOn.slice(0, 7); month < current; month = nextMonth(month)) {
    if (until !== null && month > until) break;
    months.push(month);
  }
  return months;
}

function nextMonth(month: string): string {
  const [year, value] = month.split('-').map(Number) as [number, number];
  return value === 12 ? `${year + 1}-01` : `${year}-${String(value + 1).padStart(2, '0')}`;
}

/**
 * When an invoice for a period ending `periodEnd` is due: the start of the
 * local day `netDays` after the period's last day, in the contract's zone. Net
 * 0 is due at once — the next midnight, which has already passed when the
 * invoice is raised.
 */
export function invoiceDueAt(periodEnd: string, netDays: number, timezone: string): Date {
  const zone = isTimeZone(timezone) ? timezone : 'UTC';
  const due = addDays(periodEnd, 1 + netDays);
  return new Date(zonedLocalToIso({ date: due, time: '00:00' }, zone) ?? `${due}T00:00:00Z`);
}

/*
 * ---------------------------------------------------------------------------
 * Serving
 * ---------------------------------------------------------------------------
 */

/**
 * One active location of a brand: the listing, and the places it is in — its
 * city and that city's ancestors, so a search about the region or the country
 * finds it too.
 */
export interface BrandLocation {
  readonly businessId: string;
  readonly placeIds: readonly string[];
}

/**
 * Which location a brand unit is drawn as for this request (q973).
 *
 * A search about a place shows the brand as one of its locations **in** that
 * place, rotated by the request's seed when several are, and not at all when
 * none is: a brand unit for a shop in another city advertises nothing the
 * viewer can reach. A request about no place draws any location, by the same
 * rotation. The highest `rank` wins.
 *
 * "In the place" is order-free: the request names the place and its ancestors
 * (search lists them root first, `GET /ads/serve` the place first), and a
 * location is in it when its own lineage holds **every** one of them — holding
 * only some is merely being in the same country.
 */
export function brandLocationFor(
  locations: readonly BrandLocation[],
  requestPlaceIds: readonly string[] | undefined,
  rank: (businessId: string) => number,
): string | null {
  const asked = requestPlaceIds ?? [];
  const candidates =
    asked.length === 0
      ? locations
      : locations.filter((location) => asked.every((id) => location.placeIds.includes(id)));
  let best: { readonly id: string; readonly score: number } | null = null;
  for (const location of candidates) {
    const score = rank(location.businessId);
    if (best === null || score > best.score) best = { id: location.businessId, score };
  }
  return best?.id ?? null;
}

/*
 * ---------------------------------------------------------------------------
 * Wire — an organization's campaigns
 * ---------------------------------------------------------------------------
 */

/**
 * An organization's campaign. No bid and no budget: the price and the cap are
 * the contract line's, and the placement is the product's.
 */
export const EnterpriseCampaignWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    product: EnterpriseCampaignProductSchema,
    objective: AdObjectiveSchema,
    /** A Showcase: the organization (brand) or one location. A Spotlight: a location's product. */
    subject: z
      .object({ type: z.enum(['organization', 'business', 'product']), id: IdSchema })
      .strict(),
    startsAt: IsoDateTimeSchema.nullish(),
    endsAt: IsoDateTimeSchema.nullish(),
    /**
     * P101g · one of the organization's audiences: the campaign is then served
     * only to a viewer who matches it. Absent or `null` is everybody.
     */
    audienceId: IdSchema.nullish(),
    creative: z
      .object({
        headline: z.string().trim().min(1).max(60),
        body: z.string().trim().max(140).nullish(),
        imageMediaId: IdSchema.nullish(),
        cta: AdCtaSchema,
      })
      .strict(),
  })
  .strict()
  .refine(
    (body) =>
      (ENTERPRISE_AD_PRODUCT_RULES[body.product].subjects as readonly string[]).includes(
        body.subject.type,
      ),
    { message: 'This product cannot promote this kind of subject.', path: ['subject', 'type'] },
  )
  .refine((body) => body.startsAt == null || body.endsAt == null || body.startsAt < body.endsAt, {
    message: 'A campaign ends after it starts.',
    path: ['endsAt'],
  });
export type EnterpriseCampaignWrite = z.infer<typeof EnterpriseCampaignWriteSchema>;

/*
 * ---------------------------------------------------------------------------
 * A budget per location (TASK-335 · `ADS-5`)
 * ---------------------------------------------------------------------------
 *
 * A brand campaign is drawn as one of its locations per request. The contract
 * line's daily cap is shared by every location; a location's own daily budget
 * is a second, smaller limit: once what was spent on units drawn **as that
 * location** today reaches it, the brand is no longer drawn there, and goes on
 * being drawn everywhere else. A location with no budget is limited only by
 * the line.
 *
 * Its own read and write, never a field on `AdCampaign`: the phone parses that
 * shape strictly.
 */

/** The most locations one campaign states a budget for. */
export const CAMPAIGN_LOCATION_BUDGETS_MAX = 500;

export const CampaignLocationBudgetSchema = z
  .object({
    businessId: IdSchema,
    /** Minor units of the contract's currency, per day of the contract's timezone. */
    dailyBudgetMinor: z.int().min(1).max(1_000_000_000),
  })
  .strict();
export type CampaignLocationBudget = z.infer<typeof CampaignLocationBudgetSchema>;

/** `PUT …/campaigns/:id/location-budgets` — the whole list; an absent location has no budget of its own. */
export const CampaignLocationBudgetsSchema = z
  .object({ budgets: z.array(CampaignLocationBudgetSchema).max(CAMPAIGN_LOCATION_BUDGETS_MAX) })
  .strict()
  .refine(
    (body) => new Set(body.budgets.map((row) => row.businessId)).size === body.budgets.length,
    { message: 'A location is listed once.', path: ['budgets'] },
  );
export type CampaignLocationBudgets = z.infer<typeof CampaignLocationBudgetsSchema>;

/** The Redis budget a location's spend on one campaign is counted under. */
export function locationBudgetId(campaignId: string, businessId: string): string {
  return `loc:${campaignId}:${businessId}`;
}

/**
 * The locations a brand may still be drawn as: every one with no budget of its
 * own, and every one whose spend today is under its budget. Spend is in
 * milli-minor units, as the counters keep it (1000 to a minor unit).
 */
export function locationsWithBudgetLeft<T extends { readonly businessId: string }>(
  locations: readonly T[],
  budgets: ReadonlyMap<string, number>,
  spentMillis: ReadonlyMap<string, number>,
): T[] {
  return locations.filter((location) => {
    const budget = budgets.get(location.businessId);
    if (budget === undefined) return true;
    return (spentMillis.get(location.businessId) ?? 0) < budget * 1000;
  });
}
