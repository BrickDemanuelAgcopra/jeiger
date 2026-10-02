/**
 * An organization's advertising, as its console draws it (P101i · `ADS-3`
 * over P101c's `/organizations/:id/ads/*`; feature map §26 row 4 "Enterprise
 * campaigns", §27 row 1 "brand & location ads"; ADR-143).
 *
 * The P79 split at the organization: running campaigns and reading contracts
 * is `permission.marketing.manage`; accepting a contract (its billing member's
 * saved card pays) and the invoices are `permission.billing.manage`. Starting
 * something — accepting, drafting, submitting, resuming — is behind
 * `@Requires('enterprise.ads')`; pausing and cancelling never are, because a
 * lapsed plan must still be able to stop spending.
 *
 * An organization's campaign has **no bid and no budget**: the price and the
 * daily cap are the active contract's line for its product, and the placement
 * is the product's (`ENTERPRISE_AD_PRODUCT_RULES`). So the form offers only
 * the products the active contract sells a campaign of, and for each only the
 * subjects that product may promote.
 *
 * Pure and free of `server-only`: the pages, the actions and a unit test share it.
 */

import {
  ENTERPRISE_AD_PRODUCT_RULES,
  ENTERPRISE_CAMPAIGN_PRODUCTS,
  EnterpriseCampaignWriteSchema,
  canTransitionContract,
  type AdContract,
  type AdContractStatus,
  type EnterpriseCampaignWrite,
  type PermissionKey,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ADS_BILLING, ADS_MARKETING } from '@/lib/ads-owner';

export type CampaignProduct = (typeof ENTERPRISE_CAMPAIGN_PRODUCTS)[number];

export interface OrganizationAdsTab {
  /** Under `/o/:id/ads/`. Empty is the campaigns. */
  readonly segment: string;
  readonly messageKey: string;
  /** Drawn when the viewer holds any of these at the organization. */
  readonly anyOf: readonly PermissionKey[];
}

export const ORGANIZATION_ADS_TABS: readonly OrganizationAdsTab[] = [
  { segment: '', messageKey: 'organizations.ads.tabs.campaigns', anyOf: [ADS_MARKETING] },
  { segment: 'new', messageKey: 'organizations.ads.tabs.new', anyOf: [ADS_MARKETING] },
  { segment: 'contracts', messageKey: 'organizations.ads.tabs.contracts', anyOf: [ADS_MARKETING] },
  // P101l · the organization's audiences; a campaign's creatives are on its own page.
  { segment: 'audiences', messageKey: 'organizations.ads.tabs.audiences', anyOf: [ADS_MARKETING] },
  // P101k · the Conversion API keys; a campaign's numbers and figures are on its own page.
  {
    segment: 'attribution',
    messageKey: 'organizations.ads.tabs.attribution',
    anyOf: [ADS_MARKETING],
  },
  { segment: 'invoices', messageKey: 'organizations.ads.tabs.invoices', anyOf: [ADS_BILLING] },
];

export function visibleOrganizationAdsTabs(
  permissions: readonly string[],
): readonly OrganizationAdsTab[] {
  return ORGANIZATION_ADS_TABS.filter((tab) => tab.anyOf.some((key) => permissions.includes(key)));
}

/* -------------------------------------------------------------- contracts */

/** Whether the billing member may accept it now — the contracts' own transition table. */
export function contractAcceptable(contract: Pick<AdContract, 'status'>): boolean {
  return canTransitionContract(contract.status, 'active', 'billing_member');
}

/** The statuses a contract list is ordered by: what needs an answer first. */
export const CONTRACT_ORDER: readonly AdContractStatus[] = ['offered', 'active', 'ended'];

export function contractsInOrder<T extends Pick<AdContract, 'status' | 'startsOn'>>(
  contracts: readonly T[],
): T[] {
  const rank = (status: AdContractStatus): number => CONTRACT_ORDER.indexOf(status);
  return contracts.toSorted(
    (a, b) => rank(a.status) - rank(b.status) || b.startsOn.localeCompare(a.startsOn),
  );
}

/** The contract campaigns are built under: the organization has at most one open (q973). */
export function activeContractOf<T extends Pick<AdContract, 'status'>>(
  contracts: readonly T[],
): T | undefined {
  return contracts.find((contract) => contract.status === 'active');
}

/** The products the active contract sells a campaign of, in the catalogue's order. */
export function campaignProductsOf(
  contract: Pick<AdContract, 'lines'> | undefined,
): CampaignProduct[] {
  if (contract === undefined) return [];
  const sold = new Set(contract.lines.map((line) => line.product));
  return ENTERPRISE_CAMPAIGN_PRODUCTS.filter((product) => sold.has(product));
}

export type SubjectType = EnterpriseCampaignWrite['subject']['type'];

/** What a product may promote, from the catalogue. */
export function subjectTypesOf(product: CampaignProduct): readonly SubjectType[] {
  return ENTERPRISE_AD_PRODUCT_RULES[product].subjects as readonly SubjectType[];
}

/* ------------------------------------------------------------- the form */

export const CAMPAIGN_FORM_FIELDS = {
  campaignId: 'campaignId',
  name: 'name',
  product: 'product',
  objective: 'objective',
  subjectType: 'subjectType',
  /** The subject box for each type — one is read, by `subjectType`. */
  businessId: 'subjectBusinessId',
  productId: 'subjectProductId',
  audienceId: 'audienceId',
  headline: 'headline',
  body: 'body',
  cta: 'cta',
} as const;

const F = CAMPAIGN_FORM_FIELDS;

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The control a refusal's path belongs to: `subject.type` / `subject.id` are
 * the subject box, `creative.headline` its own box, anything else its name.
 */
export function campaignControlOf(path: string): string {
  if (path.startsWith('subject')) return F.subjectType;
  if (path.startsWith('creative.')) return path.slice('creative.'.length);
  if (path === 'audienceId') return F.audienceId;
  return path.split('.')[0] ?? path;
}

/**
 * `FormData` → the write `POST`/`PUT …/ads/campaigns` takes, through the
 * schema the API applies. The organization itself is the subject of a brand
 * Showcase, so its id comes from the form's own owner field, never a box.
 */
export function parseEnterpriseCampaignForm(
  form: FormData,
  organizationId: string,
):
  | { readonly ok: true; readonly data: EnterpriseCampaignWrite }
  | { readonly ok: false; readonly error: z.ZodError } {
  const subjectType = text(form, F.subjectType);
  const subjectId =
    subjectType === 'organization'
      ? organizationId
      : subjectType === 'business'
        ? text(form, F.businessId)
        : text(form, F.productId);
  const audienceId = text(form, F.audienceId);
  const body = text(form, F.body);
  const parsed = EnterpriseCampaignWriteSchema.safeParse({
    name: text(form, F.name),
    product: text(form, F.product),
    objective: text(form, F.objective),
    subject: { type: subjectType, id: subjectId },
    audienceId: audienceId.length === 0 ? null : audienceId,
    creative: {
      headline: text(form, F.headline),
      body: body.length === 0 ? null : body,
      cta: text(form, F.cta),
    },
  });
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: parsed.error };
}
