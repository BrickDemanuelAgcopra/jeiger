/**
 * What a client may draw of the storefront `GET /brand` describes — the rules
 * the web (TASK-107g) and the phone (TASK-107h · `MON-4`) both apply, moved
 * here from `apps/web`'s `brand-view.ts` before the phone's copy was written,
 * so the two cannot paint one brand two ways.
 *
 * - {@link CORE_STOREFRONT} — what is drawn when `GET /brand` cannot be read:
 *   the core as the catalogue ships it, never a guess at a brand's look.
 * - {@link brandColorsDrawn} — the operator's colours judged again before they
 *   are painted: a stored row a later schema change or a hand edit made wrong
 *   is dropped, never escaped and kept.
 * - {@link brandAssetSrc} — a logo or favicon only from the CDN's origin.
 *
 * ## No `URL` here
 *
 * React Native's `URL` (`Libraries/Blob/URL.js`) is a set of regular
 * expressions, not the WHATWG parser: it never throws, keeps the host's case
 * and the default port, and reads `origin` off the raw text. An origin rule
 * built on it would admit on the phone what the web refuses. So the origin is
 * read here, by hand, and anything this reader is unsure of — a backslash,
 * whitespace, userinfo — is refused rather than interpreted.
 */

import type { BrandPresentation } from './brands.js';

/**
 * The core storefront as the catalogue ships it (`site.*` defaults). A test
 * holds it to `configKey(...).default`.
 */
export const CORE_STOREFRONT: BrandPresentation = Object.freeze({
  brand: null,
  siteName: 'JEIGER',
  logoUrl: null,
  faviconUrl: null,
  colors: Object.freeze({}) as Record<string, string>,
});

const TOKEN = /^[a-z0-9-]+$/u;
const COLOUR = /^#[0-9a-f]{6}$/iu;

/**
 * The operator's colours that may be painted: `#rrggbb` (lower-cased) under a
 * `[a-z0-9-]+` design-token name — `site.brand_colors`' catalogue shape. Any
 * other pair is dropped.
 */
export function brandColorsDrawn(
  colors: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string>> {
  const drawn: Record<string, string> = {};
  for (const [token, colour] of Object.entries(colors)) {
    if (!TOKEN.test(token) || typeof colour !== 'string' || !COLOUR.test(colour)) continue;
    drawn[token] = colour.toLowerCase();
  }
  return drawn;
}

const DEFAULT_PORT: Readonly<Record<string, string>> = { http: '80', https: '443' };

/** Four decimal octets, no leading zeros: the one IPv4 spelling this reader takes. */
const DOTTED_QUAD =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/u;

/**
 * WHATWG's "ends in a number": a host whose last label (a trailing dot
 * aside) is decimal or `0x` hex is parsed as IPv4, and refused when it is not
 * one — `evil.example127.1` is not an address at all (TASK-135's CI found it,
 * fast-check seed -170284238). This reader takes only {@link DOTTED_QUAD} for
 * such a host, a strict subset of what the parser accepts.
 */
function endsInANumber(host: string): boolean {
  const labels = host.split('.');
  if (labels.length > 1 && labels[labels.length - 1] === '') labels.pop();
  return /^(?:\d+|0x[0-9a-f]*)$/u.test(labels[labels.length - 1] ?? '');
}

/**
 * A host outside brackets: no bracket and no colon in it (`x:443:80` has two
 * ports and is no address to WHATWG, fast-check seed -242759283), and a dotted
 * quad if it ends in a number.
 */
function isNameOrDottedQuad(host: string): boolean {
  if (/[[\]:]/u.test(host)) return false;
  return !endsInANumber(host) || DOTTED_QUAD.test(host);
}

/**
 * `[…]` holding exactly an IPv6 address in hex groups: eight, or fewer around
 * one `::`. Nothing may follow the bracket (`[::1]x` is no host to WHATWG,
 * fast-check seed -438170936), and an embedded IPv4 tail is refused — a
 * strict subset of what the parser accepts.
 */
function isIpv6Literal(host: string): boolean {
  const inner = /^\[([0-9a-f:]+)\]$/u.exec(host)?.[1];
  if (inner === undefined) return false;
  const halves = inner.split('::');
  if (halves.length > 2) return false;
  const groups = halves.map((half) => (half === '' ? [] : half.split(':')));
  if (groups.some((part) => part.some((group) => !/^[0-9a-f]{1,4}$/u.test(group)))) return false;
  const count = groups.reduce((sum, part) => sum + part.length, 0);
  return halves.length === 2 ? count < 8 : count === 8;
}

/**
 * `scheme://host[:port]` of an absolute `http(s)` address, lower-cased with a
 * default port dropped (the WHATWG origin), or `null` — also for anything this
 * reader will not interpret: whitespace or a control character anywhere, a
 * backslash, userinfo, a percent escape or a non-ASCII host, an empty host, a
 * host ending in a number that is not a dotted quad, a bracketed host that is
 * not exactly an IPv6 address, or a port that is not one.
 */
export function httpOriginOf(address: string): string | null {
  // oxlint-disable-next-line no-control-regex -- refusing control characters is the point.
  if (/[\s\\\u0000-\u001f\u007f]/u.test(address)) return null;
  const match = /^(https?):\/\/([^/?#]*)(?:[/?#]|$)/iu.exec(address);
  if (match === null) return null;
  const scheme = (match[1] ?? '').toLowerCase();
  const authority = (match[2] ?? '').toLowerCase();
  // ASCII host characters only: a percent escape or a non-ASCII name is
  // decoded or converted by a real parser, and this one does neither.
  if (!/^[a-z0-9.\-[\]:]+$/u.test(authority)) return null;
  const portAt = authority.startsWith('[')
    ? authority.indexOf(']:') + 1
    : authority.lastIndexOf(':');
  let host = authority;
  if (portAt > 0) host = authority.slice(0, portAt);
  if (host.startsWith('[') ? !isIpv6Literal(host) : !isNameOrDottedQuad(host)) return null;
  if (portAt > 0) {
    const port = authority.slice(portAt + 1);
    if (!/^\d{1,5}$/u.test(port) || Number(port) > 65_535) return null;
    const value = String(Number(port));
    if (value !== DEFAULT_PORT[scheme]) host = `${host}:${value}`;
  }
  if (host.length === 0 || host.startsWith(':')) return null;
  return `${scheme}://${host}`;
}

/**
 * The address a brand's logo or favicon is drawn from, or `null` when it is
 * unset or off the CDN's origin (`cdnUrl`) — the caller then draws the name,
 * or the shipped icon. The CDN is the one image origin the web's CSP admits,
 * and the one the phone's operator-chosen images may come from.
 */
export function brandAssetSrc(address: string | null, cdnUrl: string): string | null {
  if (address === null || address.length === 0) return null;
  const cdn = httpOriginOf(cdnUrl);
  return cdn !== null && httpOriginOf(address) === cdn ? address : null;
}
