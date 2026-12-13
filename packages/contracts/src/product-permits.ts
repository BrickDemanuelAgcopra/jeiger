/**
 * Permits a product must carry — `BIZ-12` part D (PDD §8.15 D, PRD §12 q1500,
 * TASK-295), patterned on Shopee PH's `certification_info` (research §7).
 *
 * A permit is a **kind**, a **number**, an **expiry date** and one to five
 * **proof files**. Two levels, as Shopee has them:
 *
 * - a **seller permit** (`business_permits`: FDA LTO, Mayor's permit) is filed
 *   once per business and covers every product that needs it;
 * - a **product certification** (`product_permits`: FDA CPR, FDA CPN, NMIS,
 *   DTI PS/ICC, NTC) is filed per product.
 *
 * An administrator reviews each one (`reviewing → approved | rejected`), and the
 * business may withdraw one (`cancelled`), Shopee's four review states.
 *
 * ## One rule, here
 *
 * {@link permitBlocks} is pure so the dashboard's Permits section and the API's
 * publishing refusal (`permit_required`) ask the identical question: which of
 * the kinds a product type requires has no approved, unexpired permit today.
 * The daily expiry job asks it too.
 *
 * A permit's proofs are private: no shopper-facing shape in this file carries a
 * proof id or URL ({@link PublicPermitSchema}).
 *
 * Written without ES2023 copy methods, which the phone's runtime may lack (q856).
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabularies
 * ---------------------------------------------------------------------------
 */

/** Seller permit (once per business) or product certification (per product). */
export const PERMIT_LEVELS = ['business', 'product'] as const;
export const PermitLevelSchema = z.enum(PERMIT_LEVELS);
export type PermitLevel = z.infer<typeof PermitLevelSchema>;

/** The PH permits research §7 found Shopee asking for, by the goods that need them. */
export const PERMIT_KINDS = [
  'fda_lto',
  'mayors_permit',
  'fda_cpr',
  'fda_cpn',
  'nmis_meat',
  'dti_ps_icc',
  'ntc_registration',
] as const;
export const PermitKindSchema = z.enum(PERMIT_KINDS);
export type PermitKind = z.infer<typeof PermitKindSchema>;

/** Shopee's review states: Reviewing, Approved, Rejected, Cancelled. */
export const PERMIT_STATUSES = ['reviewing', 'approved', 'rejected', 'cancelled'] as const;
export const PermitStatusSchema = z.enum(PERMIT_STATUSES);
export type PermitStatus = z.infer<typeof PermitStatusSchema>;

export interface PermitKindInfo {
  readonly level: PermitLevel;
  /** What a shopper reads: "FDA CPR". */
  readonly label: string;
  /** The agency that issues it, shown beside the number. */
  readonly issuer: string;
}

/** Each kind's level, label and issuer (research §7). */
export const PERMIT_KIND_INFO: Readonly<Record<PermitKind, PermitKindInfo>> = {
  fda_lto: { level: 'business', label: 'FDA LTO', issuer: 'Food and Drug Administration' },
  mayors_permit: {
    level: 'business',
    label: "Mayor's permit",
    issuer: 'City or municipal government',
  },
  fda_cpr: { level: 'product', label: 'FDA CPR', issuer: 'Food and Drug Administration' },
  fda_cpn: { level: 'product', label: 'FDA CPN', issuer: 'Food and Drug Administration' },
  nmis_meat: { level: 'product', label: 'NMIS', issuer: 'National Meat Inspection Service' },
  dti_ps_icc: {
    level: 'product',
    label: 'DTI PS/ICC',
    issuer: 'Department of Trade and Industry',
  },
  ntc_registration: {
    level: 'product',
    label: 'NTC',
    issuer: 'National Telecommunications Commission',
  },
};

export function permitLevelOf(kind: PermitKind): PermitLevel {
  return PERMIT_KIND_INFO[kind].level;
}

/** The kinds filed at one level, in catalogue order. */
export function permitKindsAt(level: PermitLevel): PermitKind[] {
  return PERMIT_KINDS.filter((kind) => PERMIT_KIND_INFO[kind].level === level);
}

/** The refusal code publishing answers while a required permit is missing or expired. */
export const PERMIT_REQUIRED = 'permit_required' as const;

/** At most this many proof files per permit (Shopee's `certification_proofs[]`). */
export const PERMIT_MAX_PROOFS = 5;
export const PERMIT_NUMBER_MAX_LENGTH = 64;
export const PERMIT_NOTE_MAX_LENGTH = 500;

/** A calendar date, `yyyy-mm-dd`. */
export const PermitDateSchema = z.iso.date();

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

/** Which kinds a product type lists, and whether publishing needs each. */
export const ProductTypePermitSchema = z
  .object({
    permitKind: PermitKindSchema,
    required: z.boolean(),
  })
  .strict();
export type ProductTypePermit = z.infer<typeof ProductTypePermitSchema>;

/** What the dashboard sends to file (or replace) a permit. */
export const PermitFileSchema = z
  .object({
    permitKind: PermitKindSchema,
    number: z.string().trim().min(1).max(PERMIT_NUMBER_MAX_LENGTH),
    expiresOn: PermitDateSchema,
    proofMediaIds: z.array(IdSchema).min(1).max(PERMIT_MAX_PROOFS),
  })
  .strict();
export type PermitFile = z.infer<typeof PermitFileSchema>;

/** An administrator's decision. A rejection says why, so the business can fix it. */
export const PermitDecisionSchema = z
  .object({
    status: z.enum(['approved', 'rejected']),
    note: z.string().trim().max(PERMIT_NOTE_MAX_LENGTH).nullish(),
  })
  .strict()
  .refine((decision) => decision.status === 'approved' || (decision.note ?? '').length > 0, {
    message: 'Say why the permit is rejected.',
    path: ['note'],
  });
export type PermitDecision = z.infer<typeof PermitDecisionSchema>;

/**
 * A permit as the business that filed it and an administrator read it. The
 * proof URLs are short-lived signed URLs (absent for a file that is not an
 * image or was rejected by moderation).
 */
export const PermitSchema = z
  .object({
    id: IdSchema,
    level: PermitLevelSchema,
    businessId: IdSchema,
    /** Null for a seller permit. */
    productId: IdSchema.nullable(),
    permitKind: PermitKindSchema,
    number: z.string(),
    expiresOn: PermitDateSchema,
    proofMediaIds: z.array(IdSchema),
    proofUrls: z.array(z.string()).optional(),
    status: PermitStatusSchema,
    note: z.string().nullable(),
    reviewedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Permit = z.infer<typeof PermitSchema>;

export const PermitListSchema = z.object({ items: z.array(PermitSchema) }).strict();
export type PermitList = z.infer<typeof PermitListSchema>;

/** The admin review queue, with the names a reviewer needs beside each row. */
export const AdminPermitSchema = PermitSchema.extend({
  businessName: z.string().nullable(),
  productName: z.string().nullable(),
}).strict();
export type AdminPermit = z.infer<typeof AdminPermitSchema>;

export const AdminPermitPageSchema = z
  .object({ items: z.array(AdminPermitSchema), total: z.int().nonnegative() })
  .strict();
export type AdminPermitPage = z.infer<typeof AdminPermitPageSchema>;

/** One kind a product's type lists, and where the product stands on it. */
export const ProductPermitRequirementSchema = z
  .object({
    permitKind: PermitKindSchema,
    level: PermitLevelSchema,
    required: z.boolean(),
    /** The newest permit of this kind at its level, or null when none was filed. */
    permit: PermitSchema.nullable(),
    /** Approved and not expired today. */
    live: z.boolean(),
  })
  .strict();
export type ProductPermitRequirement = z.infer<typeof ProductPermitRequirementSchema>;

/** The product editor's Permits section. */
export const ProductPermitStateSchema = z
  .object({
    requirements: z.array(ProductPermitRequirementSchema),
    /** Required kinds that would stop publishing today. */
    blocks: z.array(PermitKindSchema),
  })
  .strict();
export type ProductPermitState = z.infer<typeof ProductPermitStateSchema>;

/** What a shopper sees: the kind, its number and issuer — never a proof. */
export const PublicPermitSchema = z
  .object({
    kind: PermitKindSchema,
    label: z.string(),
    number: z.string(),
    issuer: z.string(),
  })
  .strict();
export type PublicPermit = z.infer<typeof PublicPermitSchema>;

/*
 * ---------------------------------------------------------------------------
 * Rules
 * ---------------------------------------------------------------------------
 */

/** The facts {@link permitBlocks} reads off a permit. */
export interface PermitStanding {
  readonly permitKind: PermitKind;
  readonly status: PermitStatus;
  /** `yyyy-mm-dd`. */
  readonly expiresOn: string;
}

/** The UTC calendar day of an instant, `yyyy-mm-dd` — the day expiry is judged on. */
export function permitToday(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Approved, and valid through its expiry date. */
export function isPermitLive(permit: PermitStanding, today: string): boolean {
  return permit.status === 'approved' && permit.expiresOn >= today;
}

export interface PermitBlocks {
  /** Required kinds with no approved permit at all. */
  readonly missing: PermitKind[];
  /** Required kinds whose approved permits have all expired. */
  readonly expired: PermitKind[];
}

/**
 * Which required kinds stop a product being published today.
 *
 * A seller kind is read from the business's permits, a product kind from the
 * product's. A kind is clear when one permit of it is approved and unexpired;
 * it is **expired** when it had approved permits and every one has lapsed, and
 * **missing** otherwise (none filed, or still reviewing, rejected, cancelled).
 */
export function permitBlocks(
  required: readonly PermitKind[],
  businessPermits: readonly PermitStanding[],
  productPermits: readonly PermitStanding[],
  today: string,
): PermitBlocks {
  const missing: PermitKind[] = [];
  const expired: PermitKind[] = [];
  const seen = new Set<PermitKind>();
  for (const kind of required) {
    if (seen.has(kind)) continue;
    seen.add(kind);
    const pool = permitLevelOf(kind) === 'business' ? businessPermits : productPermits;
    const ofKind = pool.filter((permit) => permit.permitKind === kind);
    if (ofKind.some((permit) => isPermitLive(permit, today))) continue;
    if (ofKind.some((permit) => permit.status === 'approved')) expired.push(kind);
    else missing.push(kind);
  }
  return { missing, expired };
}

/** Every kind {@link permitBlocks} names, missing first. */
export function blockingPermitKinds(blocks: PermitBlocks): PermitKind[] {
  return [...blocks.missing, ...blocks.expired];
}

/** "FDA CPR · FR-123456" — the line a product page shows. */
export function formatPermit(permit: Pick<PublicPermit, 'label' | 'number'>): string {
  return `${permit.label} · ${permit.number}`;
}

/** The sentence a refusal carries: "FDA LTO (missing), FDA CPR (expired)". */
export function permitBlocksSentence(blocks: PermitBlocks): string {
  const parts = [
    ...blocks.missing.map((kind) => `${PERMIT_KIND_INFO[kind].label} (missing)`),
    ...blocks.expired.map((kind) => `${PERMIT_KIND_INFO[kind].label} (expired)`),
  ];
  return parts.join(', ');
}
