/**
 * `ADMIN_IP_ALLOWLIST` — feature map §38's "security" row, as a pure function.
 *
 * A module with no imports so `proxy.ts` can call it on every request and
 * `test/unit/ip-allowlist.test.ts` can exercise the parsing without a server.
 *
 * ## Three properties, and each one is a decision
 *
 * 1. **Empty means no restriction.** A deployment that has not configured one
 *    must not lock itself out, and an allow-list that silently matched nothing
 *    would do exactly that. `undefined`, `''` and `'  ,  '` are all "everybody".
 * 2. **A malformed entry never widens the list.** It is dropped, and
 *    {@link parseAllowlist} reports it so `proxy.ts` can log it once — a typo
 *    in a CIDR should narrow or annoy, never open.
 * 3. **It is not an authorisation.** Network position proves nothing about who
 *    is asking, and the forwarded address it reads is only as good as the
 *    ingress that appended it — see {@link clientAddress}. Every route this console calls is
 *    gated again at the API by `@AdminOnly()` and `@RequiresPermission()`. This
 *    narrows who may reach the surface at all, and nothing more — which is why
 *    it is allowed to be optional in the first place.
 */

/** A parsed entry: the network bytes and how many leading bits are significant. */
export interface AllowlistEntry {
  readonly bytes: Uint8Array;
  readonly prefixBits: number;
}

export interface ParsedAllowlist {
  readonly entries: readonly AllowlistEntry[];
  /** Entries that could not be parsed, verbatim, so a boot log can name them. */
  readonly invalid: readonly string[];
}

/**
 * Parse the comma-separated environment value.
 *
 * A bare address is accepted and read as a full-length prefix — `/32` for IPv4,
 * `/128` for IPv6 — because "let this one machine in" is the common case and
 * making somebody write the suffix invites the typo this function exists to
 * survive.
 */
export function parseAllowlist(value: string | undefined): ParsedAllowlist {
  const entries: AllowlistEntry[] = [];
  const invalid: string[] = [];

  for (const raw of (value ?? '').split(',')) {
    const text = raw.trim();
    if (text.length === 0) continue;

    const entry = parseEntry(text);
    if (entry === undefined) invalid.push(text);
    else entries.push(entry);
  }

  return { entries, invalid };
}

/**
 * Whether an address is allowed.
 *
 * An empty list allows everything — see the header. An address that cannot be
 * parsed is **refused** when a list exists, because the alternative is that a
 * malformed `X-Forwarded-For` becomes the way past the list.
 */
export function isAllowed(address: string | undefined, list: ParsedAllowlist): boolean {
  if (list.entries.length === 0) return true;

  const bytes = parseAddress(address ?? '');
  if (bytes === undefined) return false;

  return list.entries.some((entry) => matches(bytes, entry));
}

/**
 * Proxies in front of this app whose `X-Forwarded-For` entry is believed: one,
 * the ingress. The same count as the API's `trust proxy` (`apps/api/src/bootstrap.ts`).
 */
const TRUSTED_PROXY_HOPS = 1;

/**
 * The client's address, from the headers an ingress sets.
 *
 * The entry of `X-Forwarded-For` that {@link TRUSTED_PROXY_HOPS} proxies wrote,
 * counted from the **end** — the last one, behind the one ingress. NGINX
 * Ingress (v5.6.1, `version1/nginx.ingress.tmpl`) sends
 * `X-Forwarded-For $proxy_add_x_forwarded_for`: whatever the client sent, with
 * the peer it saw appended. Everything before that entry is the client's own
 * writing, so the first entry — the "original client" by convention — is
 * exactly the one a client chooses (PRD §12 q1213).
 *
 * A header present but malformed — an empty last entry, `a,,` — answers that
 * empty entry rather than falling back, so a list that exists refuses it. A
 * chain shorter than the hop count cannot have passed the ingress and answers
 * `undefined`, refused too. `X-Real-IP` (`$remote_addr` at the same ingress) is
 * the fallback only when `X-Forwarded-For` is absent.
 *
 * Behind a second proxy (Cloudflare's, q1212) this answers that proxy's address,
 * and the hop count is what changes.
 */
export function clientAddress(headers: { get(name: string): string | null }): string | undefined {
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded !== null && forwarded.length > 0) {
    const entries = forwarded.split(',');
    if (entries.length < TRUSTED_PROXY_HOPS) return undefined;
    return entries[entries.length - TRUSTED_PROXY_HOPS]?.trim();
  }

  const real = headers.get('x-real-ip');
  if (real !== null && real.trim().length > 0) return real.trim();

  return undefined;
}

/** `203.0.113.0/24`, `2001:db8::/32`, `198.51.100.7`, or `undefined`. */
function parseEntry(text: string): AllowlistEntry | undefined {
  const slash = text.lastIndexOf('/');
  const addressText = slash === -1 ? text : text.slice(0, slash);
  const bytes = parseAddress(addressText);
  if (bytes === undefined) return undefined;

  const maxBits = bytes.length * 8;
  if (slash === -1) return { bytes, prefixBits: maxBits };

  const suffix = text.slice(slash + 1);
  // `/0xa` and `/ 8` are typos, not prefixes. Digits only.
  if (!/^\d{1,3}$/u.test(suffix)) return undefined;

  const prefixBits = Number(suffix);
  if (prefixBits > maxBits) return undefined;

  return { bytes, prefixBits };
}

/**
 * An address as bytes — 4 for IPv4, 16 for IPv6.
 *
 * An IPv4-mapped IPv6 address (`::ffff:203.0.113.5`) is returned as its four
 * IPv4 bytes, because that is how a dual-stack Node process reports a v4 client
 * and an operator writing `203.0.113.0/24` means those clients too. Without
 * this the allow-list would silently stop matching the moment the ingress was
 * reconfigured for IPv6.
 */
export function parseAddress(text: string): Uint8Array | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;

  // `[2001:db8::1]`, as a URL authority writes it.
  const bare = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;

  if (bare.includes(':')) {
    const six = parseIpv6(bare);
    if (six === undefined) return undefined;
    return unmapIpv4(six);
  }

  return parseIpv4(bare);
}

function parseIpv4(text: string): Uint8Array | undefined {
  const parts = text.split('.');
  if (parts.length !== 4) return undefined;

  const bytes = new Uint8Array(4);
  for (const [index, part] of parts.entries()) {
    // No leading zeros: `010` is octal to some parsers and decimal to others,
    // and an allow-list that disagrees with the resolver about what an address
    // means is worse than one that refuses to guess.
    if (!/^(0|[1-9]\d{0,2})$/u.test(part)) return undefined;
    const value = Number(part);
    if (value > 255) return undefined;
    bytes[index] = value;
  }
  return bytes;
}

function parseIpv6(text: string): Uint8Array | undefined {
  // A zone identifier (`fe80::1%eth0`) names an interface, not a network.
  const withoutZone = text.split('%')[0] ?? '';

  const halves = withoutZone.split('::');
  if (halves.length > 2) return undefined;

  const head = halves[0] ?? '';
  const tail = halves.length === 2 ? (halves[1] ?? '') : undefined;

  const leading = head.length === 0 ? [] : head.split(':');
  const trailing = tail === undefined || tail.length === 0 ? [] : tail.split(':');

  /*
   * A trailing IPv4 literal — `::ffff:203.0.113.5` — occupies the last two
   * groups. It is popped off whichever half holds it and written into the last
   * four bytes at the end, because it is four bytes rather than two groups of
   * hex and the group parser would reject it.
   */
  let tailIpv4: Uint8Array | undefined;
  const last = trailing.length > 0 ? trailing.at(-1) : leading.at(-1);
  if (last !== undefined && last.includes('.')) {
    tailIpv4 = parseIpv4(last);
    if (tailIpv4 === undefined) return undefined;
    if (trailing.length > 0) trailing.pop();
    else leading.pop();
  }

  const parsedLeading = toGroups(leading);
  const parsedTrailing = toGroups(trailing);
  if (parsedLeading === undefined || parsedTrailing === undefined) return undefined;

  const ipv4Groups = tailIpv4 === undefined ? 0 : 2;
  const stated = parsedLeading.length + parsedTrailing.length + ipv4Groups;

  const groups: number[] = [];
  if (tail === undefined) {
    // No `::`, so every group must be written out.
    if (stated !== 8) return undefined;
    groups.push(...parsedLeading);
  } else {
    // `::` stands for at least one zero group, so eight written groups plus a
    // `::` is malformed rather than merely redundant.
    if (stated > 7) return undefined;
    const elided = Array.from<number>({ length: 8 - stated }).fill(0);
    groups.push(...parsedLeading, ...elided, ...parsedTrailing);
  }

  const bytes = new Uint8Array(16);
  for (const [index, group] of groups.entries()) {
    bytes[index * 2] = (group >> 8) & 0xff;
    bytes[index * 2 + 1] = group & 0xff;
  }

  if (tailIpv4 !== undefined) bytes.set(tailIpv4, 12);
  return bytes;
}

function toGroups(parts: readonly string[]): number[] | undefined {
  const groups: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/iu.test(part)) return undefined;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

/** `::ffff:a.b.c.d` reduced to its four IPv4 bytes. See {@link parseAddress}. */
function unmapIpv4(bytes: Uint8Array): Uint8Array {
  const isMapped =
    bytes.length === 16 &&
    bytes.slice(0, 10).every((byte) => byte === 0) &&
    bytes[10] === 0xff &&
    bytes[11] === 0xff;

  return isMapped ? bytes.slice(12) : bytes;
}

/** Whether an address falls inside one entry's network. */
function matches(address: Uint8Array, entry: AllowlistEntry): boolean {
  /*
   * A v4 address is never inside a v6 network, and the reverse. Comparing them
   * by truncating bytes would make `::/0` match everything including v4, which
   * is not what anybody writing it means.
   */
  if (address.length !== entry.bytes.length) return false;

  const wholeBytes = Math.floor(entry.prefixBits / 8);
  for (let index = 0; index < wholeBytes; index += 1) {
    if (address[index] !== entry.bytes[index]) return false;
  }

  const remainingBits = entry.prefixBits % 8;
  if (remainingBits === 0) return true;

  const mask = (0xff << (8 - remainingBits)) & 0xff;
  return ((address[wholeBytes] ?? 0) & mask) === ((entry.bytes[wholeBytes] ?? 0) & mask);
}
