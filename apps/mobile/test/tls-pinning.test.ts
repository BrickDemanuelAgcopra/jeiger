/**
 * The certificate-pinning config plugin, and the masonry's column arithmetic.
 *
 * Both are build-time or layout-time functions whose failure surfaces a long
 * way from the mistake:
 *
 * - A malformed pin-set does not fail the build. It fails a **TLS handshake**,
 *   on a signed release, on somebody else's phone — and the only symptom is an
 *   app that cannot reach the API at all. The plugin's refusals are therefore
 *   the tests that matter most in this file.
 * - A column count off by one gutter is a feed with a column hanging past the
 *   screen edge, which looks like a styling problem and is arithmetic.
 */

import { columnsFor, columnWidthFor } from '@/lib/masonry';

/*
 * `require`, not `import`: the plugin is CommonJS because Expo's config
 * pipeline `require()`s it, and its exported helpers have no type declarations.
 */
const plugin = require('../plugins/with-tls-pinning') as {
  pinsFor: (
    props: { profile?: string },
    environment: Record<string, string | undefined>,
  ) => string[];
  pinnedDomains: (pins: string[], hosts?: string[]) => Record<string, unknown>;
  networkSecurityConfig: (pins: string[], hosts?: string[]) => string;
  PINNED_HOSTS: string[];
  MINIMUM_PINS: number;
};

/** Two distinct, plausible base64 SPKI digests. */
const PINS = [
  'YLh1dUR9y6Kja30RrAn7JKnbQG/uEtLMkBgFF2Fuihg=',
  'Vjs8r4z+80wjNcr1YKepWQboSIRi63WsWXhIMN+eWys=',
];

describe('which builds get pinned', () => {
  it('pins staging and production', () => {
    expect(plugin.pinsFor({ profile: 'production' }, { JEIGER_TLS_PINS: PINS.join(',') })).toEqual(
      PINS,
    );
    expect(plugin.pinsFor({ profile: 'staging' }, { JEIGER_TLS_PINS: PINS.join(',') })).toEqual(
      PINS,
    );
  });

  it('does not pin a development build, even when pins are present', () => {
    // A development build talks to `http://localhost` over a Metro tunnel with
    // no certificate to pin. Pinning there makes the app unable to load at all,
    // which is how pinning gets switched off wholesale and never switched back.
    expect(plugin.pinsFor({ profile: 'development' }, { JEIGER_TLS_PINS: PINS.join(',') })).toEqual(
      [],
    );
    expect(plugin.pinsFor({}, { JEIGER_TLS_PINS: PINS.join(',') })).toEqual([]);
  });
});

describe('the refusals', () => {
  it('refuses a pinned build with fewer than two pins', () => {
    // One pin is an app that bricks itself on the next certificate rotation:
    // every handshake fails, and the fix is a store release that takes days to
    // reach users.
    expect(() => plugin.pinsFor({ profile: 'production' }, { JEIGER_TLS_PINS: PINS[0] })).toThrow(
      /at least 2/u,
    );

    expect(() => plugin.pinsFor({ profile: 'production' }, {})).toThrow(/JEIGER_TLS_PINS/u);
  });

  it('refuses a duplicate, which satisfies a count and is not a backup', () => {
    expect(() =>
      plugin.pinsFor({ profile: 'production' }, { JEIGER_TLS_PINS: `${PINS[0]},${PINS[0]}` }),
    ).toThrow(/duplicate/u);
  });

  it('ignores whitespace and empty entries in the list', () => {
    expect(
      plugin.pinsFor({ profile: 'production' }, { JEIGER_TLS_PINS: ` ${PINS[0]} , ,${PINS[1]}, ` }),
    ).toEqual(PINS);
  });
});

describe('the iOS declaration', () => {
  it('pins the leaf key, which is what the recipe hashes (TASK-109a2)', () => {
    const domains = plugin.pinnedDomains(PINS, ['api.jeiger.com']);
    const entry = domains['api.jeiger.com'] as Record<string, unknown>;

    // `NSPinnedLeafIdentities`: ATS matches it against the leaf certificate's
    // SPKI, and `openssl s_client … x509 -pubkey` hashes the leaf. Under
    // `NSPinnedCAIdentities` (a CA or sub-CA only) these digests never match,
    // and with both keys present ATS demands a match in each.
    expect(entry['NSPinnedLeafIdentities']).toEqual([
      { 'SPKI-SHA256-BASE64': PINS[0] },
      { 'SPKI-SHA256-BASE64': PINS[1] },
    ]);
    expect(entry['NSIncludesSubdomains']).toBe(true);
    expect(entry['NSPinnedCAIdentities']).toBeUndefined();
  });

  it('covers every pinned host', () => {
    expect(Object.keys(plugin.pinnedDomains(PINS))).toEqual(plugin.PINNED_HOSTS);
  });
});

describe('the Android declaration', () => {
  const xml = plugin.networkSecurityConfig(PINS, ['api.jeiger.com']);

  it('writes a pin-set with both digests', () => {
    expect(xml).toContain('<pin-set>');
    expect(xml).toContain(`<pin digest="SHA-256">${PINS[0] ?? ''}</pin>`);
    expect(xml).toContain(`<pin digest="SHA-256">${PINS[1] ?? ''}</pin>`);
  });

  it('forbids cleartext to the same host', () => {
    // A pinned build that still accepted plain HTTP has pinned nothing: a
    // downgrade skips TLS entirely.
    expect(xml).toContain('cleartextTrafficPermitted="false"');
    expect(xml).toContain('<domain includeSubdomains="true">api.jeiger.com</domain>');
  });

  it('sets no expiration, so the pin-set cannot switch itself off', () => {
    // Android stops enforcing an expired pin-set. That is its escape hatch
    // against bricking — and it is also a security control that silently
    // lapses. The backup pin is the answer used instead.
    expect(xml).not.toContain('expiration');
  });
});

describe('the masonry column count', () => {
  const ladder = { sm: 2, md: 3, lg: 4, xl: 5, colMinPx: 160, gapPx: 12 };

  it('fits as many columns as the configured minimum width allows', () => {
    // 390pt phone: (390 + 12) / (160 + 12) = 2.33 → 2.
    expect(columnsFor(ladder, 390)).toBe(2);
    // 834pt tablet: 4.9 → 4, capped by the `lg` rung.
    expect(columnsFor(ladder, 834)).toBe(4);
  });

  it('never returns zero, however narrow the screen', () => {
    // A `colMinPx` wider than the device would otherwise produce no columns
    // and an empty feed.
    // A phone never holds a browser-sized minimum against itself (TASK-304).
    expect(columnsFor({ ...ladder, colMinPx: 800 }, 320)).toBe(2);
    expect(columnsFor({ ...ladder, colMinPx: 800 }, 780)).toBe(1);
  });

  it('honours the administrator’s ceiling for the breakpoint', () => {
    // The ladder is `/admin/feed/rules`, so an operator who wants one column
    // on a phone gets one however wide it is.
    expect(columnsFor({ ...ladder, sm: 1 }, 390)).toBe(1);
  });

  it('divides the remaining width by the gutters a row actually has', () => {
    // Two columns on a 390pt screen: three gutters (outside, between,
    // outside), so 390 - 36 = 354, halved.
    expect(columnWidthFor(ladder, 390, 2)).toBe(177);
    // No ladder yet — the first render, before the page has arrived.
    expect(columnWidthFor(null, 390, 2)).toBe(195);
  });
});
