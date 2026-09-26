/**
 * The public API (P91 · `INT-1`, `MON-3`; feature map §36 row 2, §39 "Places-style API
 * monetization"; PDD §14; ADR-118).
 *
 * Feature map §39 sells "tiered plans e.g., Base / Enhanced / Premium + per-call
 * overage", and gives the plan builder three properties: **included calls, rate
 * limits and fields per tier**. Everything a tier decides is therefore data — an
 * `api_plans` row — and everything here is what every surface must agree about
 * that data: the scopes, the four resources and the fields each one can expose,
 * the tier and credential wire shapes, and the pure functions that apply a tier
 * (masking, the monthly rollup, the per-tier OpenAPI document).
 *
 * ## A field a tier does not buy is absent
 *
 * `maskPublicRecord` picks; it never nulls. A `null` would tell a Base
 * integrator that the listing *has no phone number*, which is a false statement
 * about the listing, and it would make the Base and Premium documents describe
 * the same object with different meanings. Every record schema below therefore
 * has `id` required and every other field optional, and a tier's OpenAPI document
 * lists only the properties it sells.
 *
 * ## The overage base is a call count
 *
 * `MON-1` makes "API overage" a `fee_schedule` row, and the fee engine is
 * arithmetic on a base amount. For stream `api_overage` the base handed to it is
 * **the number of calls past the tier's allowance** (`apiOverageBase`), so a
 * `pct` row's basis points read as ten-thousandths of a minor unit per call —
 * 2,000 bps is 0.2 minor units a call, $2 per thousand — and a `tiered` row is a
 * volume ladder. The rounding happens once, on the month's total (PRD §12 q749).
 */

import { z } from 'zod';

import { BusinessAddressSchema, PriceLevelSchema } from './business.js';
import { CalendarDateSchema } from './business-hours.js';
import { EventStatusSchema, EventTypeSchema } from './event.js';
import { CoordinatesSchema } from './geo.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';
import { StockStatusSchema } from './product.js';
import { EventFormatSchema } from './search.js';
import {
  ServiceBudgetSchema,
  ServiceLeadSourceSchema,
  ServiceLeadStatusSchema,
  ServiceProjectTimingSchema,
} from './services.js';

/* ------------------------------------------------------------ resources */

/** Feature map §36 row 2's four APIs: "Places-style, Leads, Events, Products". */
export const PUBLIC_API_RESOURCES = ['places', 'events', 'products', 'leads'] as const;
export type PublicApiResource = (typeof PUBLIC_API_RESOURCES)[number];
export const PublicApiResourceSchema = z.enum(PUBLIC_API_RESOURCES);

/**
 * One read scope per resource. Read-only by design: nothing in §36 or §39 asks
 * for a third party to *write* to JEIGER, and a write scope would be a
 * requirement nobody wrote (q750).
 */
export const PUBLIC_API_SCOPES = [
  'places:read',
  'events:read',
  'products:read',
  'leads:read',
] as const;
export type PublicApiScope = (typeof PUBLIC_API_SCOPES)[number];
export const PublicApiScopeSchema = z.enum(PUBLIC_API_SCOPES);

export const PUBLIC_API_SCOPE_OF: Readonly<Record<PublicApiResource, PublicApiScope>> = {
  places: 'places:read',
  events: 'events:read',
  products: 'products:read',
  leads: 'leads:read',
};

/**
 * A published listing, as the Places API may expose it.
 *
 * Built from the same row the public listing page reads, minus everything that
 * page itself withholds (the owner) and everything that is a *rendering* choice
 * a plan sells rather than a fact (logo, CTA, slideshow).
 */
export const PublicApiPlaceSchema = z
  .object({
    id: IdSchema,
    slug: z.string().optional(),
    name: z.string().optional(),
    description: z.string().nullable().optional(),
    specialties: z.array(z.string()).optional(),
    address: BusinessAddressSchema.nullable().optional(),
    coordinates: CoordinatesSchema.nullable().optional(),
    locationId: IdSchema.nullable().optional(),
    phone: z.string().nullable().optional(),
    website: z.string().nullable().optional(),
    email: z.string().nullable().optional(),
    priceLevel: PriceLevelSchema.nullable().optional(),
    yearsInBusiness: z.int().nullable().optional(),
    categoryIds: z.array(IdSchema).optional(),
    primaryCategoryId: IdSchema.nullable().optional(),
    highlights: z.array(z.string()).optional(),
    timezone: z.string().nullable().optional(),
    openNow: z.boolean().nullable().optional(),
    verified: z.boolean().optional(),
    updatedAt: IsoDateTimeSchema.optional(),
  })
  .strict();
export type PublicApiPlace = z.infer<typeof PublicApiPlaceSchema>;

/**
 * A published event anybody may see. **Never** the online link (P49: one decision
 * service decides who sees it, and lists never carry it), the organizer (a
 * person) or anything about who is going.
 */
export const PublicApiEventSchema = z
  .object({
    id: IdSchema,
    type: EventTypeSchema.optional(),
    status: EventStatusSchema.optional(),
    title: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    startsAt: IsoDateTimeSchema.nullable().optional(),
    durationMin: z.int().nullable().optional(),
    timezone: z.string().nullable().optional(),
    format: EventFormatSchema.optional(),
    isPaid: z.boolean().optional(),
    venueBusinessId: IdSchema.nullable().optional(),
    locationId: IdSchema.nullable().optional(),
    address: z.string().nullable().optional(),
    categoryId: IdSchema.nullable().optional(),
    groupId: IdSchema.nullable().optional(),
    seriesId: IdSchema.nullable().optional(),
    currency: CurrencyCodeSchema.optional(),
    estimatedCostMinor: MinorUnitsSchema.nullable().optional(),
    publishedAt: IsoDateTimeSchema.nullable().optional(),
    updatedAt: IsoDateTimeSchema.optional(),
  })
  .strict();
export type PublicApiEvent = z.infer<typeof PublicApiEventSchema>;

/** An active product. Images are not exposed yet: they are signed URLs with a lifetime (q751). */
export const PublicApiProductSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema.optional(),
    slug: z.string().optional(),
    name: z.string().optional(),
    description: z.string().nullable().optional(),
    priceMinor: MinorUnitsSchema.nullable().optional(),
    currency: CurrencyCodeSchema.optional(),
    categoryId: IdSchema.nullable().optional(),
    tags: z.array(z.string()).optional(),
    stockStatus: StockStatusSchema.optional(),
    url: z.string().nullable().optional(),
    featured: z.boolean().optional(),
    updatedAt: IsoDateTimeSchema.optional(),
  })
  .strict();
export type PublicApiProduct = z.infer<typeof PublicApiProductSchema>;

/**
 * A lead delivered to **the calling application's own business** — the
 * business's CRM pulling its own inbox. The project's answers, photos and the
 * consumer's coordinates are not here (the location is already a label, P80),
 * and nothing identifies the consumer.
 */
export const PublicApiLeadSchema = z
  .object({
    id: IdSchema,
    status: ServiceLeadStatusSchema.optional(),
    source: ServiceLeadSourceSchema.optional(),
    deliveredAt: IsoDateTimeSchema.optional(),
    viewedAt: IsoDateTimeSchema.nullable().optional(),
    firstResponseAt: IsoDateTimeSchema.nullable().optional(),
    categoryId: IdSchema.optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    timing: ServiceProjectTimingSchema.optional(),
    desiredDate: CalendarDateSchema.nullable().optional(),
    budget: ServiceBudgetSchema.nullable().optional(),
    locationLabel: z.string().optional(),
  })
  .strict();
export type PublicApiLead = z.infer<typeof PublicApiLeadSchema>;

export const PUBLIC_API_RECORD_SCHEMAS = {
  places: PublicApiPlaceSchema,
  events: PublicApiEventSchema,
  products: PublicApiProductSchema,
  leads: PublicApiLeadSchema,
} as const satisfies Record<PublicApiResource, z.ZodObject>;

export interface PublicApiRecordOf {
  places: PublicApiPlace;
  events: PublicApiEvent;
  products: PublicApiProduct;
  leads: PublicApiLead;
}

/** Every field each resource can expose, `id` excluded (it is always present). */
export const PUBLIC_API_FIELDS: Readonly<Record<PublicApiResource, readonly string[]>> = {
  places: fieldsOf(PublicApiPlaceSchema),
  events: fieldsOf(PublicApiEventSchema),
  products: fieldsOf(PublicApiProductSchema),
  leads: fieldsOf(PublicApiLeadSchema),
};

function fieldsOf(schema: z.ZodObject): readonly string[] {
  return Object.keys(schema.shape).filter((key) => key !== 'id');
}

export function isPublicApiField(resource: PublicApiResource, field: string): boolean {
  return PUBLIC_API_FIELDS[resource].includes(field);
}

/* ------------------------------------------------------------------ tiers */

export const API_PLAN_STATUSES = ['draft', 'active', 'retired'] as const;
export type ApiPlanStatus = (typeof API_PLAN_STATUSES)[number];
export const ApiPlanStatusSchema = z.enum(API_PLAN_STATUSES);

/**
 * What a tier exposes, per resource. A resource absent from the map is a
 * resource the tier does not sell, whatever its scopes say; a field not in the
 * catalogue is refused rather than ignored, because a typo in a plan builder is
 * a field somebody paid for and never receives.
 */
export const ApiPlanFieldsSchema = z
  .partialRecord(PublicApiResourceSchema, z.array(z.string().min(1).max(60)).max(60))
  .superRefine((fields, ctx) => {
    for (const resource of PUBLIC_API_RESOURCES) {
      for (const [index, field] of (fields[resource] ?? []).entries()) {
        if (!isPublicApiField(resource, field)) {
          ctx.addIssue({
            code: 'custom',
            path: [resource, index],
            message: `"${field}" is not a ${resource} field the public API can expose.`,
          });
        }
      }
    }
  });
export type ApiPlanFields = z.infer<typeof ApiPlanFieldsSchema>;

const ApiPlanSlugSchema = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/u);

export const ApiPlanSchema = z
  .object({
    id: IdSchema,
    slug: ApiPlanSlugSchema,
    name: z.string(),
    description: z.string().nullable(),
    status: ApiPlanStatusSchema,
    /** Calls a month included in the price; everything past it is `api_overage`. */
    includedCallsPerMonth: z.int().min(0),
    rateLimitPerMinute: z.int().min(1),
    scopes: z.array(PublicApiScopeSchema),
    fields: ApiPlanFieldsSchema,
    /** The monthly price in minor units; `0` for a free tier. Invoiced by TASK-091b. */
    priceMinor: MinorUnitsSchema.nonnegative(),
    currency: CurrencyCodeSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ApiPlan = z.infer<typeof ApiPlanSchema>;

export const ApiPlanInputSchema = z
  .object({
    slug: ApiPlanSlugSchema,
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500).nullable(),
    includedCallsPerMonth: z.int().min(0).max(1_000_000_000),
    rateLimitPerMinute: z.int().min(1).max(100_000),
    scopes: z.array(PublicApiScopeSchema).max(PUBLIC_API_SCOPES.length),
    fields: ApiPlanFieldsSchema,
    priceMinor: MinorUnitsSchema.nonnegative(),
    currency: CurrencyCodeSchema,
  })
  .strict();
export type ApiPlanInput = z.infer<typeof ApiPlanInputSchema>;

/**
 * What the pure functions below read of a tier — readonly, so a store row and a
 * parsed wire object both fit without a copy.
 */
export interface ApiPlanTerms {
  readonly slug: string;
  readonly name: string;
  readonly scopes: readonly PublicApiScope[];
  readonly fields: ApiPlanFields;
  readonly rateLimitPerMinute: number;
}

/** The tier as a developer sees it before choosing one: no internal timestamps. */
export const PublicApiPlanSchema = ApiPlanSchema.omit({
  createdAt: true,
  updatedAt: true,
}).strict();
export type PublicApiPlan = z.infer<typeof PublicApiPlanSchema>;

/**
 * The fields a tier actually serves for one resource.
 *
 * The tier's list, intersected with a platform ceiling when one applies — the
 * Places API's is `business.api_fields` (P26), which ships empty, so no listing
 * field leaves the platform until an administrator opts it in *and* a tier
 * sells it. `undefined` means no ceiling.
 */
export function effectivePublicFields(
  plan: Pick<ApiPlanTerms, 'fields'>,
  resource: PublicApiResource,
  ceiling?: readonly string[],
): readonly string[] {
  const sold = plan.fields[resource] ?? [];
  const catalogued = sold.filter((field) => isPublicApiField(resource, field));
  return ceiling === undefined ? catalogued : catalogued.filter((field) => ceiling.includes(field));
}

/** May a tier's credential be granted this scope at all? */
export function planSellsScope(
  plan: Pick<ApiPlanTerms, 'scopes' | 'fields'>,
  scope: PublicApiScope,
): boolean {
  const resource = PUBLIC_API_RESOURCES.find((entry) => PUBLIC_API_SCOPE_OF[entry] === scope);
  return (
    plan.scopes.includes(scope) && resource !== undefined && plan.fields[resource] !== undefined
  );
}

/**
 * Tier field-masking: `id` plus exactly the fields the tier serves, and only
 * those the record has. A field the tier does not sell is **absent**, never
 * `null` (see the header).
 */
export function maskPublicRecord<R extends PublicApiResource>(
  _resource: R,
  record: PublicApiRecordOf[R],
  fields: readonly string[],
): PublicApiRecordOf[R] {
  const source = record as Record<string, unknown>;
  const masked: Record<string, unknown> = { id: source['id'] };
  for (const field of fields) {
    if (field !== 'id' && Object.hasOwn(source, field) && source[field] !== undefined) {
      masked[field] = source[field];
    }
  }
  return masked as PublicApiRecordOf[R];
}

/* ------------------------------------------------------------ credentials */

export const API_APPLICATION_STATUSES = ['active', 'suspended'] as const;
export type ApiApplicationStatus = (typeof API_APPLICATION_STATUSES)[number];
export const ApiApplicationStatusSchema = z.enum(API_APPLICATION_STATUSES);

export const API_CREDENTIAL_STATUSES = ['active', 'revoked'] as const;
export type ApiCredentialStatus = (typeof API_CREDENTIAL_STATUSES)[number];
export const ApiCredentialStatusSchema = z.enum(API_CREDENTIAL_STATUSES);

/** Visible prefixes, so a leaked secret is recognisable by a secret scanner and by a person. */
export const API_KEY_PREFIX = 'jk_';
export const API_CLIENT_SECRET_PREFIX = 'jcs_';
export const API_CLIENT_ID_PREFIX = 'jci_';
export const API_ACCESS_TOKEN_PREFIX = 'jat_';

/** A credential: `<prefix><43 base64url characters>` (256 bits). */
export function looksLikeApiSecret(value: unknown, prefix: string): value is string {
  return (
    typeof value === 'string' &&
    value.startsWith(prefix) &&
    /^[A-Za-z0-9_-]{43}$/u.test(value.slice(prefix.length))
  );
}

const CidrSchema = z.union([z.cidrv4(), z.cidrv6()]);

export const ApiApplicationSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    name: z.string(),
    description: z.string().nullable(),
    status: ApiApplicationStatusSchema,
    suspendedReason: z.string().nullable(),
    apiPlanId: IdSchema,
    /** The version this application is pinned to — one of `api.supported_versions`. */
    apiVersion: z.string(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ApiApplication = z.infer<typeof ApiApplicationSchema>;

export const ApiApplicationInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500).nullable(),
    apiPlanId: IdSchema,
    apiVersion: z.string().min(1).max(10),
  })
  .strict();
export type ApiApplicationInput = z.infer<typeof ApiApplicationInputSchema>;

export const ApiKeySchema = z
  .object({
    id: IdSchema,
    applicationId: IdSchema,
    name: z.string(),
    /** The first characters of the secret, for recognising it on a screen. */
    prefix: z.string(),
    scopes: z.array(PublicApiScopeSchema),
    allowedCidrs: z.array(CidrSchema),
    status: ApiCredentialStatusSchema,
    lastUsedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    revokedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ApiKey = z.infer<typeof ApiKeySchema>;

/** Answered once, when the key is made: the secret is never readable again. */
export const ApiKeyCreatedSchema = z.object({ key: ApiKeySchema, secret: z.string() }).strict();
export type ApiKeyCreated = z.infer<typeof ApiKeyCreatedSchema>;

export const ApiKeyInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    scopes: z.array(PublicApiScopeSchema).min(1).max(PUBLIC_API_SCOPES.length),
    allowedCidrs: z.array(CidrSchema).max(50),
  })
  .strict();
export type ApiKeyInput = z.infer<typeof ApiKeyInputSchema>;

export const ApiOauthClientSchema = z
  .object({
    id: IdSchema,
    applicationId: IdSchema,
    name: z.string(),
    clientId: z.string(),
    scopes: z.array(PublicApiScopeSchema),
    status: ApiCredentialStatusSchema,
    createdAt: IsoDateTimeSchema,
    revokedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ApiOauthClient = z.infer<typeof ApiOauthClientSchema>;

export const ApiOauthClientCreatedSchema = z
  .object({ client: ApiOauthClientSchema, clientSecret: z.string() })
  .strict();
export type ApiOauthClientCreated = z.infer<typeof ApiOauthClientCreatedSchema>;

export const ApiOauthClientInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    scopes: z.array(PublicApiScopeSchema).min(1).max(PUBLIC_API_SCOPES.length),
  })
  .strict();
export type ApiOauthClientInput = z.infer<typeof ApiOauthClientInputSchema>;

/** RFC 6749 §5.1, the client-credentials answer. */
export const ApiTokenResponseSchema = z
  .object({
    access_token: z.string(),
    token_type: z.literal('Bearer'),
    expires_in: z.int().min(1),
    scope: z.string(),
  })
  .strict();
export type ApiTokenResponse = z.infer<typeof ApiTokenResponseSchema>;

/* ---------------------------------------------------------------- metering */

export const API_USAGE_MONTH_STATUSES = ['open', 'closed'] as const;
export type ApiUsageMonthStatus = (typeof API_USAGE_MONTH_STATUSES)[number];

export const ApiUsageDaySchema = z
  .object({ day: CalendarDateSchema, resource: PublicApiResourceSchema, calls: z.int().min(0) })
  .strict();
export type ApiUsageDay = z.infer<typeof ApiUsageDaySchema>;

export const ApiUsageMonthSchema = z
  .object({
    applicationId: IdSchema,
    /** `YYYY-MM`, UTC. */
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/u),
    apiPlanId: IdSchema,
    includedCalls: z.int().min(0),
    calls: z.int().min(0),
    overageCalls: z.int().min(0),
    overageAmountMinor: MinorUnitsSchema.nonnegative(),
    currency: CurrencyCodeSchema,
    feeScheduleId: IdSchema.nullable(),
    status: z.enum(API_USAGE_MONTH_STATUSES),
    computedAt: IsoDateTimeSchema,
  })
  .strict();
export type ApiUsageMonth = z.infer<typeof ApiUsageMonthSchema>;

/** A month of one application's usage: its days, and the rollup once one has run. */
export const ApiUsageReportSchema = z
  .object({
    applicationId: IdSchema,
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/u),
    days: z.array(ApiUsageDaySchema),
    /** `null` until the hourly rollup has computed this month. */
    totals: ApiUsageMonthSchema.nullable(),
  })
  .strict();
export type ApiUsageReport = z.infer<typeof ApiUsageReportSchema>;

export interface ApiUsageTotals {
  readonly calls: number;
  readonly overageCalls: number;
}

/**
 * The monthly rollup: the month's calls, **recomputed** from every daily row,
 * and the calls past the allowance. A pure function of rows, so the nightly job
 * and a re-run after a late flush write the same number (P64: a figure derived
 * from rows is recomputed, never incremented).
 */
export function apiUsageRollup(
  days: readonly Pick<ApiUsageDay, 'calls'>[],
  includedCalls: number,
): ApiUsageTotals {
  const calls = days.reduce((total, day) => total + day.calls, 0);
  return { calls, overageCalls: Math.max(0, calls - Math.max(0, includedCalls)) };
}

/** The base handed to `FEE_ENGINE` for stream `api_overage` — a call count (see the header). */
export function apiOverageBase(totals: ApiUsageTotals): number {
  return totals.overageCalls;
}

/** `YYYY-MM` of an instant, in UTC. */
export function apiUsageMonthOf(at: Date): string {
  return at.toISOString().slice(0, 7);
}

/** The first day of a `YYYY-MM` month and the first day of the next, as `YYYY-MM-DD`. */
export function apiUsageMonthBounds(month: string): {
  readonly from: string;
  readonly until: string;
} {
  const [year, index] = month.split('-').map(Number) as [number, number];
  const next = new Date(Date.UTC(year, index, 1));
  return { from: `${month}-01`, until: next.toISOString().slice(0, 10) };
}

/* --------------------------------------------------------- per-tier OpenAPI */

export interface PublicApiDocumentOptions {
  /** Absolute base URL of the public API, e.g. `https://api.jeiger.app/api/v1/public`. */
  readonly serverUrl: string;
  /** The version the document describes. */
  readonly version: string;
  /** Per-resource ceilings, as `effectivePublicFields` takes them. */
  readonly ceilings?: Partial<Record<PublicApiResource, readonly string[]>>;
}

type JsonSchema = Record<string, unknown>;

/**
 * The OpenAPI 3.0 document one tier sees (PDD §18: "OpenAPI schema tests for public
 * API tiers").
 *
 * Generated from the same zod schemas the API masks with, so the document cannot
 * describe a field the response does not carry: each resource's schema is picked
 * down to `effectivePublicFields`, and a resource the tier does not sell has no
 * paths. A pure function of the tier row, so it is what the contract test
 * snapshots and what `GET /public/openapi.json` serves.
 */
export function publicApiOpenApiFor(
  plan: ApiPlanTerms,
  options: PublicApiDocumentOptions,
): JsonSchema {
  const paths: Record<string, unknown> = {};
  const schemas: Record<string, unknown> = { Error: ERROR_SCHEMA };

  for (const resource of PUBLIC_API_RESOURCES) {
    if (!planSellsScope(plan, PUBLIC_API_SCOPE_OF[resource])) continue;
    const fields = effectivePublicFields(plan, resource, options.ceilings?.[resource]);
    const name = RECORD_NAMES[resource];
    schemas[name] = recordJsonSchema(resource, fields);
    schemas[`${name}Page`] = {
      type: 'object',
      additionalProperties: false,
      required: ['items', 'nextCursor'],
      properties: {
        items: { type: 'array', items: { $ref: `#/components/schemas/${name}` } },
        nextCursor: { type: 'string', nullable: true },
      },
    };
    const security = [{ apiKey: [] }, { oauth2: [PUBLIC_API_SCOPE_OF[resource]] }];
    paths[`/${resource}`] = {
      get: {
        operationId: `list${name}s`,
        security,
        parameters: listParameters(resource),
        responses: responses(`${name}Page`),
      },
    };
    paths[`/${resource}/{id}`] = {
      get: {
        operationId: `get${name}`,
        security,
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { ...responses(name), '404': errorResponse('No such record.') },
      },
    };
  }

  return {
    openapi: '3.0.3',
    info: {
      title: `JEIGER public API — ${plan.name}`,
      version: options.version,
      description:
        `The ${plan.slug} tier: ${String(plan.rateLimitPerMinute)} requests a minute per ` +
        'application. Fields a tier does not include are absent from responses, never null.',
    },
    servers: [{ url: options.serverUrl }],
    paths,
    components: {
      schemas,
      securitySchemes: {
        apiKey: { type: 'apiKey', in: 'header', name: 'x-jeiger-api-key' },
        oauth2: {
          type: 'oauth2',
          flows: {
            clientCredentials: {
              tokenUrl: `${options.serverUrl}/oauth/token`,
              scopes: Object.fromEntries(
                plan.scopes.map((scope) => [scope, `Read ${scope.split(':')[0] ?? scope}`]),
              ),
            },
          },
        },
      },
    },
  };
}

const RECORD_NAMES: Readonly<Record<PublicApiResource, string>> = {
  places: 'Place',
  events: 'Event',
  products: 'Product',
  leads: 'Lead',
};

const ERROR_SCHEMA = {
  type: 'object',
  required: ['code', 'message'],
  properties: {
    code: { type: 'string' },
    message: { type: 'string' },
    details: { type: 'object', additionalProperties: true },
  },
};

function errorResponse(description: string): JsonSchema {
  return {
    description,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  };
}

function responses(schema: string): JsonSchema {
  return {
    '200': {
      description: 'OK',
      content: { 'application/json': { schema: { $ref: `#/components/schemas/${schema}` } } },
    },
    '401': errorResponse('No credential, or one that is revoked or unknown.'),
    '403': errorResponse('The credential lacks the scope, or the application is suspended.'),
    '429': errorResponse('The tier’s per-minute limit; `details.resetsAt` says when it lifts.'),
  };
}

function listParameters(resource: PublicApiResource): JsonSchema[] {
  const common: JsonSchema[] = [
    { name: 'cursor', in: 'query', required: false, schema: { type: 'string' } },
    {
      name: 'limit',
      in: 'query',
      required: false,
      schema: { type: 'integer', minimum: 1, maximum: 100 },
    },
  ];
  if (resource === 'places' || resource === 'products' || resource === 'events') {
    common.push({
      name: 'categoryId',
      in: 'query',
      required: false,
      schema: { type: 'string', format: 'uuid' },
    });
  }
  if (resource === 'places' || resource === 'events') {
    common.push({
      name: 'locationId',
      in: 'query',
      required: false,
      schema: { type: 'string', format: 'uuid' },
    });
  }
  if (resource === 'products') {
    common.push({
      name: 'businessId',
      in: 'query',
      required: false,
      schema: { type: 'string', format: 'uuid' },
    });
  }
  return common;
}

function recordJsonSchema(resource: PublicApiResource, fields: readonly string[]): JsonSchema {
  const picked = Object.fromEntries([
    ['id', true],
    ...fields.map((field) => [field, true]),
  ]) as Record<string, true>;
  const schema = (PUBLIC_API_RECORD_SCHEMAS[resource] as z.ZodObject).pick(picked);
  return z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io: 'output',
    reused: 'inline',
    unrepresentable: 'any',
    // A private registry, so a schema somebody registered an `id` for elsewhere
    // is not extracted into a `$defs` this document never declares.
    metadata: z.registry<Record<string, unknown>>(),
  }) as JsonSchema;
}
