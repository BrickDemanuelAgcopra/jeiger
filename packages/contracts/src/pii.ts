/**
 * Scrubbing personal data out of text before it leaves the platform (`AI-1`).
 *
 * Feature map §33 lists "guardrails" among what the AI console administers and
 * says nothing about what one is. This is the one guardrail that is a pure
 * function and therefore belongs here rather than in `apps/api`: it has no
 * dependencies, it is the same on the web client's preview as on the server's
 * outbound call, and it is where the acceptance criterion "PII scrub test"
 * points.
 *
 * ## What it is for, and what it is not for
 *
 * It exists for **one** boundary: text JEIGER is about to hand to a third-party
 * model provider. It is not a storage control, not a display control and not a
 * substitute for `PiiCipher` — `modules/identity` encrypts an address at rest
 * and that is a different mechanism with a different threat model. What this
 * addresses is narrower and specific: a provider retains prompts, trains on
 * some of them under some contracts, and is a breach surface JEIGER does not
 * operate. A review body that contains a phone number should not become part of
 * that surface merely because somebody asked for a summary of it.
 *
 * ## Three rules
 *
 * **1. It returns counts, never captures.** `redactions` says *two email
 * addresses were removed*, not which. The counts are what a call log and an
 * admin console can hold safely — and the whole reason this platform's AI call
 * log is metadata-only is that it never has to hold the text in the first
 * place. A scrubber that handed back what it found would recreate the archive
 * it exists to prevent.
 *
 * **2. Every detector is independently switchable, because scrubbing is wrong
 * as often as it is right.** Redacting an address out of "summarise this
 * review" is correct; redacting it out of "does this message look like a scam"
 * destroys the signal, and out of an assistant asked "what is my email" makes
 * the feature nonsense. So there is no global setting: `ai_prompts.guardrails_json`
 * carries the set per prompt, and a prompt that scrubs nothing is a legitimate
 * configuration somebody chose.
 *
 * **3. A false positive is worse than a miss, for the numeric detectors.** A
 * six-digit order number is not a card and a build number is not an IP address.
 * The card detector therefore requires a Luhn checksum and a plausible length,
 * and the IP detector requires every octet to be in range — because a scrubber
 * that mangles ordinary text is one an operator switches off entirely, and then
 * nothing is scrubbed at all.
 *
 * ## What it deliberately does not detect
 *
 * Names, street addresses and dates of birth. All three need a model or a
 * gazetteer to find, all three have enormous false-positive rates against
 * ordinary prose, and a regex that "sort of" catches names would give a false
 * assurance — which is worse than the honest statement that this function
 * handles identifiers with structure and nothing else. Recorded as a PRD §12
 * open question.
 */

/*
 * ---------------------------------------------------------------------------
 * What a detector is
 * ---------------------------------------------------------------------------
 */

/**
 * The kinds of identifier this function knows how to find.
 *
 * A closed list, because `ai_prompts.guardrails_json` stores a subset of it and
 * a key that is not here would be a guardrail an administrator configured and
 * nothing applied.
 */
export const PII_KINDS = ['email', 'phone', 'card', 'ip', 'uuid'] as const;
export type PiiKind = (typeof PII_KINDS)[number];

/**
 * What each kind is replaced with.
 *
 * Typed placeholders rather than a uniform `[redacted]`, because the model
 * still needs to know that *an email address was here* to write a coherent
 * summary — "contact them at [EMAIL]" reads correctly and "contact them at
 * [redacted]" is ambiguous with a redacted name, a redacted price and a
 * redacted anything else.
 *
 * Square brackets rather than angle ones: a prompt is often rendered into JSON
 * or HTML downstream, and `<EMAIL>` is a tag in one of those.
 */
export const PII_PLACEHOLDER: Readonly<Record<PiiKind, string>> = {
  email: '[EMAIL]',
  phone: '[PHONE]',
  card: '[CARD]',
  ip: '[IP]',
  uuid: '[ID]',
};

/** How many of each kind were removed. A kind that matched nothing is absent. */
export type PiiRedactionCounts = Partial<Record<PiiKind, number>>;

export interface ScrubResult {
  /** The text with every enabled detector's matches replaced. */
  readonly text: string;
  /** Counts only — see rule 1. */
  readonly redactions: PiiRedactionCounts;
  /** True when anything at all was replaced, so a caller need not sum the map. */
  readonly scrubbed: boolean;
}

/*
 * ---------------------------------------------------------------------------
 * The detectors
 * ---------------------------------------------------------------------------
 */

/**
 * An address, deliberately narrower than RFC 5322.
 *
 * RFC 5322 permits quoted local parts, comments and addresses with no dot in
 * the domain; a regex covering it is famously several kilobytes and matches
 * things nobody would call an email address. This covers what people actually
 * write, requires a dot-separated TLD of at least two letters, and treats a
 * trailing dot as punctuation rather than part of the address.
 */
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;

/**
 * A telephone number, in the shapes people write them.
 *
 * Requires either a leading `+` or a separator inside the number, so a bare run
 * of nine digits — an order id, a timestamp, a postcode in some countries — is
 * not a phone number. Between 7 and 15 digits, 15 being E.164's maximum.
 *
 * The `(?<![\d-])` / `(?![\d-])` guards stop a match starting or ending part
 * way through a longer digit run, which is what makes "card number
 * 4111-1111-1111-1111" fail this detector rather than matching a fragment of
 * it — the card detector is the one that should claim it.
 */
const PHONE =
  /(?<![\d-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?\d{1,4}(?:[\s.-]\d{2,4}){1,4}(?![\d-])/g;

/** A run of 13–19 digits with optional separators — a *candidate* card, before Luhn. */
const CARD_CANDIDATE = /(?<![\d-])(?:\d[ -]?){12,18}\d(?![\d-])/g;

/** Four dotted octets. Range-checked below, so `1.2.3.400` and `4.6.1.2026` are not IPs. */
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;

/**
 * A run of hex digits and colons — a *candidate* IPv6 address, before
 * {@link isIpv6}.
 *
 * A trivial pattern with the real check in a function, for the reason the IPv4
 * detector splits the same way: an IPv6 regex that tries to express the `::`
 * elision inline is a pattern nobody can review, and the one first written here
 * matched a compressed address as *two* addresses — the elision split it in
 * half. A candidate plus a validator is both correct and readable.
 *
 * The `(?<!\w)` / `(?!\w)` guards are what keep `std::vector` out: a match
 * cannot start part way through a word, and `d::` in the middle of one is
 * therefore never a candidate.
 */
const IPV6_CANDIDATE = /(?<![:.\w])[0-9A-Fa-f:]{2,45}(?![:.\w])/g;

/**
 * A JEIGER identifier.
 *
 * Not personal data in itself, and redacted anyway: a uuid is a **correlation
 * handle**. A provider that retains two prompts carrying the same account id
 * can link them, and JEIGER's ids appear in prompts whenever a template
 * interpolates one. Removing them costs nothing, because a model has no use for
 * a uuid.
 */
const UUID = /\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\b/g;

/**
 * The Luhn check digit, which is what separates a card from a long number.
 *
 * Every major scheme's numbers satisfy it, and a random 16-digit run satisfies
 * it about one time in ten — so it turns a detector that mangles order numbers
 * into one that almost never does. Rule 3.
 */
export function passesLuhn(digits: string): boolean {
  if (!/^\d+$/u.test(digits)) return false;

  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = digits.charCodeAt(index) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * A real IPv6 address, by RFC 4291's two shapes.
 *
 * Either eight groups, or one `::` elision with at most seven groups around it.
 * Every group is one to four hex digits. That is enough to accept every address
 * a person writes and to reject a MAC address (six groups, no elision), a
 * timestamp (`12:30:45`) and a namespaced identifier.
 *
 * An IPv4-mapped address (`::ffff:192.0.2.1`) and a zone index (`fe80::1%eth0`)
 * are deliberately not accepted: both are rare in user-written text, and the
 * IPv4 detector claims the mapped half of the first anyway.
 */
function isIpv6(value: string): boolean {
  if (!value.includes(':')) return false;

  const elisions = value.split('::').length - 1;
  if (elisions > 1) return false;

  const group = /^[0-9A-Fa-f]{1,4}$/u;

  if (elisions === 1) {
    const [head = '', tail = ''] = value.split('::');
    const headGroups = head === '' ? [] : head.split(':');
    const tailGroups = tail === '' ? [] : tail.split(':');
    if (headGroups.length + tailGroups.length > 7) return false;
    // `::` alone is the unspecified address and is not worth redacting; one
    // group either side is the least that reads as an address.
    if (headGroups.length + tailGroups.length === 0) return false;
    return [...headGroups, ...tailGroups].every((part) => group.test(part));
  }

  const groups = value.split(':');
  return groups.length === 8 && groups.every((part) => group.test(part));
}

/** Every octet in range. `1.2.3.400` is four numbers with dots, not an address. */
function isIpv4(value: string): boolean {
  const octets = value.split('.');
  if (octets.length !== 4) return false;
  return octets.every((octet) => {
    if (!/^\d{1,3}$/u.test(octet)) return false;
    const parsed = Number.parseInt(octet, 10);
    return parsed >= 0 && parsed <= 255;
  });
}

/*
 * ---------------------------------------------------------------------------
 * `scrubPii`
 * ---------------------------------------------------------------------------
 */

export interface ScrubOptions {
  /**
   * Which detectors to run. Defaults to every one.
   *
   * An empty array is a legitimate choice and means "scrub nothing" — see rule
   * 2. It is not treated as "unset", because a prompt whose guardrails say to
   * scrub nothing must not silently get the default.
   */
  readonly kinds?: readonly PiiKind[];
}

/**
 * Replace every identifier an enabled detector finds.
 *
 * Pure and total: the same input gives the same output, nothing is captured,
 * and no input throws. Order matters — **card before phone**, because a
 * separated card number also looks like a long phone number, and the more
 * specific claim should win.
 *
 * @param text Any string. A non-string is not accepted; callers stringify.
 */
export function scrubPii(text: string, options: ScrubOptions = {}): ScrubResult {
  const kinds = new Set<PiiKind>(options.kinds ?? PII_KINDS);
  const redactions: Record<string, number> = {};
  let output = text;

  const replace = (kind: PiiKind, pattern: RegExp, accept?: (match: string) => boolean): void => {
    if (!kinds.has(kind)) return;

    let count = 0;
    // A fresh RegExp per call: the module-level patterns are `g`, which makes
    // `lastIndex` stateful, and a shared one would skip matches on the second
    // call. `replace` with `g` resets it, but constructing here also makes the
    // function safe to call concurrently, which a module-level `exec` loop is
    // not.
    output = output.replace(new RegExp(pattern.source, pattern.flags), (match) => {
      if (accept !== undefined && !accept(match)) return match;
      count += 1;
      return PII_PLACEHOLDER[kind];
    });

    if (count > 0) redactions[kind] = (redactions[kind] ?? 0) + count;
  };

  // Email first: an address contains no digits in its structure, so it cannot
  // be confused with the numeric detectors, and removing it early stops a
  // numeric local part from being read as a phone number.
  replace('email', EMAIL);
  replace('uuid', UUID);
  // IPv6 before IPv4 for the same reason card precedes phone: the longer,
  // more specific pattern claims its text first.
  replace('ip', IPV6_CANDIDATE, isIpv6);
  replace('ip', IPV4, isIpv4);
  replace('card', CARD_CANDIDATE, (match) => passesLuhn(match.replaceAll(/[ -]/gu, '')));
  replace('phone', PHONE, (match) => {
    const digits = match.replaceAll(/\D/gu, '');
    return digits.length >= 7 && digits.length <= 15;
  });

  return {
    text: output,
    redactions: redactions as PiiRedactionCounts,
    scrubbed: Object.keys(redactions).length > 0,
  };
}

/** The total across every kind — what a log line records as `piiRedacted`. */
export function totalRedactions(counts: PiiRedactionCounts): number {
  return Object.values(counts).reduce<number>((total, count) => total + (count ?? 0), 0);
}
