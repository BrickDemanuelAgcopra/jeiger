/**
 * Which storefront a request is on, and how its brand is drawn (TASK-107g ·
 * `MON-4`; feature map §39 "White-label / multi-brand deployments … theme";
 * ADR-011 §2).
 *
 * Pure, and importable by a Client Component: the server half
 * (`lib/server/brand.ts`) reads the request and `GET /brand`, and everything
 * that decides what reaches the page is here, where a test can sweep it.
 *
 * ## The host is forwarded, never the brand
 *
 * This app does not know which hostnames belong to which brand — the API's
 * directory does, and only for **verified** domains of **active** brands. So
 * the web hands the API the hostname the visitor typed (`X-Forwarded-Host`,
 * which the API honours from the one hop it trusts, and that hop is this
 * server) and lets `resolveRequestBrand` decide. Naming a brand in
 * `x-jeiger-brand` instead would need a host-to-brand table here, a second
 * copy of the directory that could disagree with the first.
 *
 * ## What an operator's settings may put on the page
 *
 * The theme is the operator's text, stored after its catalogue schema judged
 * it (`site.brand_colors`: `#rrggbb` values under `[a-z0-9-]+` names). It is
 * judged again here before it becomes a style, because a stored row that a
 * later schema change or a hand edit made wrong must not become CSS: a pair
 * that is not that shape is dropped, never escaped and kept.
 *
 * A logo or favicon is drawn only from the **CDN's origin** — the one image
 * origin this app's CSP (`img-src`) and `next/image` admit. An address
 * anywhere else would be blocked by the browser and drawn as a broken image,
 * so the name is drawn instead (PRD §12 q1202).
 */

import { normalizeBrandHostname } from '@jeiger/contracts';

/** `GET /brand`'s answer, as this app reads it (`BrandPresentationSchema`). */
export interface Storefront {
  /** The brand this request resolved to, or `null` on the core storefront. */
  readonly brand: { readonly slug: string; readonly name: string } | null;
  readonly siteName: string;
  readonly logoUrl: string | null;
  readonly faviconUrl: string | null;
  readonly colors: Readonly<Record<string, string>>;
}

/**
 * The core storefront as the catalogue ships it — what is drawn when `GET
 * /brand` cannot be read. Never a brand's look: a guess at one would be a
 * brand's customers shown somebody else's.
 */
export const CORE_STOREFRONT: Storefront = {
  brand: null,
  siteName: 'JEIGER',
  logoUrl: null,
  faviconUrl: null,
  colors: {},
};

/**
 * The hostname a request was addressed to, in the one form a brand domain is
 * stored in, or `null` when there is none: the `Host` header without its port,
 * read by contracts' `normalizeBrandHostname` (lower case, labels, never an
 * address). `localhost` and `127.0.0.1` are `null` — neither can be a brand's.
 */
export function brandHostOf(host: string | null | undefined): string | null {
  if (host === null || host === undefined) return null;
  const trimmed = host.trim();
  // An IPv6 literal (`[::1]:3000`) is an address, never a brand's domain.
  if (trimmed.startsWith('[')) return null;
  const colon = trimmed.lastIndexOf(':');
  const name = colon < 0 ? trimmed : trimmed.slice(0, colon);
  if (colon >= 0 && !/^\d{1,5}$/u.test(trimmed.slice(colon + 1))) return null;
  return normalizeBrandHostname(name);
}

const TOKEN = /^[a-z0-9-]+$/u;
const COLOUR = /^#[0-9a-f]{6}$/iu;

/** A design-token override as the `--jeiger-*` layer names it (`tailwind-preset.ts`). */
export type BrandThemeVariable = `--jeiger-${string}`;

/**
 * The theme's colours as custom properties on `<html>`, the override layer the
 * design system reserves for exactly this (`--color-x: var(--jeiger-x, …)`).
 * A pair whose name or value is not the catalogue's shape is dropped.
 */
export function brandThemeStyle(
  colors: Readonly<Record<string, string>>,
): Readonly<Record<BrandThemeVariable, string>> {
  const style: Record<BrandThemeVariable, string> = {};
  for (const [token, colour] of Object.entries(colors)) {
    if (!TOKEN.test(token) || typeof colour !== 'string' || !COLOUR.test(colour)) continue;
    style[`--jeiger-${token}`] = colour.toLowerCase();
  }
  return style;
}

/** The origin of an absolute `http(s)` address, or `null`. */
function originOf(address: string): string | null {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * The address a brand's logo or favicon is drawn from, or `null` when it is
 * unset or off the CDN's origin (`cdnUrl`, `NEXT_PUBLIC_CDN_URL`) — the
 * caller then draws the name, or the shipped icon.
 */
export function brandAssetSrc(address: string | null, cdnUrl: string): string | null {
  if (address === null || address.length === 0) return null;
  const cdn = originOf(cdnUrl);
  return cdn !== null && originOf(address) === cdn ? address : null;
}
