/** The brands' audit vocabulary and page sizes (TASK-107a). */

export const BRAND_AUDIT = {
  create: 'brand.create',
  update: 'brand.update',
  transition: 'brand.transition',
  domainAdd: 'brand.domain_add',
  domainVerify: 'brand.domain_verify',
  domainRemove: 'brand.domain_remove',
  // TASK-107i · a failed operator payout tried again by hand.
  payoutRetry: 'brand.payout_retry',
} as const;

export const BRAND_AUDIT_ENTITY = {
  brand: 'brand',
  domain: 'brand_domain',
  payout: 'brand_payout',
} as const;

export const BRANDS_DEFAULT_PAGE = 25;
export const BRANDS_MAX_PAGE = 100;

/** 24 random bytes, 32 characters of base64url: the domain challenge token. */
export const BRAND_DOMAIN_TOKEN_BYTES = 24;
