/**
 * Certificate pinning for the production and staging builds.
 *
 * CLAUDE.md, Mobile: *"SSL pinning in prod"*. There is no Expo module for it,
 * and there does not need to be — both platforms support pinning declaratively,
 * so this plugin writes the two native declarations and adds no runtime code:
 *
 * - **iOS** — `NSAppTransportSecurity.NSPinnedDomains` in `Info.plist`
 *   (iOS 14+). ATS enforces it below `URLSession`, so it covers `fetch`,
 *   `socket.io` and every image load without a line of JavaScript.
 * - **Android** — a `<pin-set>` in `res/xml/network_security_config.xml`,
 *   referenced from the manifest's `android:networkSecurityConfig`. Enforced by
 *   the platform's TLS stack, so it covers OkHttp and Cronet alike.
 *
 * Declarative pinning is not merely less code; it is the version that cannot be
 * bypassed by a library that opens its own socket, which is what a
 * JavaScript-level check would miss.
 *
 * ## Why development builds are excluded
 *
 * A development build talks to `http://localhost:3001` over a Metro tunnel with
 * no certificate to pin, and `expo start` serves the bundle over plain HTTP. A
 * pin applied there does not fail closed in a useful way — it makes the app
 * unable to load at all, which is how pinning gets switched off wholesale and
 * then never switched back on. So the profile decides, and the profile comes
 * from `eas.json`.
 *
 * ## Why a backup pin is required rather than encouraged
 *
 * A pin-set with one key is an app that bricks itself the day the certificate
 * is rotated: every TLS handshake fails, and the fix is a store release that
 * takes days to reach users. So this plugin **refuses to build** a pinned
 * profile with fewer than two pins. The second must be the SPKI hash of the
 * **next leaf key** — generated ahead of the rotation and kept offline — and
 * never a second hash of the same key, which looks like a backup and is not
 * one. Not the issuing CA's key: iOS matches these pins against the **leaf**
 * certificate only (below), so a CA digest would satisfy Android and never
 * iOS, and the iOS build would brick at the first rotation (TASK-109a2).
 *
 * ## Where the pins come from
 *
 * `JEIGER_TLS_PINS`, as a comma-separated list of base64 SHA-256 SPKI digests —
 * exactly what
 * `openssl s_client -connect api.jeiger.com:443 | openssl x509 -pubkey -noout |
 *  openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`
 * prints. They are **public** values (a digest of a public key), so they live
 * in `eas.json`'s env rather than in EAS secrets; what must not leak is the
 * private key, which is not here.
 *
 * The pure transforms are exported so `test/tls-pinning.test.ts` can assert the
 * shape of both declarations without a native project on disk.
 */

const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
  withInfoPlist,
} = require('@expo/config-plugins');
const { mkdirSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');

/** The hosts a pinned build is allowed to talk to. */
const PINNED_HOSTS = ['api.jeiger.com', 'jeiger.com'];

/** The Android file the pin-set is written to, relative to the project root. */
const NETWORK_SECURITY_CONFIG_PATH = 'android/app/src/main/res/xml/network_security_config.xml';

/** The manifest attribute that points at it. */
const MANIFEST_ATTRIBUTE = 'android:networkSecurityConfig';

/** Two pins minimum: one pin is an app that bricks on the next rotation. */
const MINIMUM_PINS = 2;

/** Profiles that get pinned. Development deliberately does not — see the header. */
const PINNED_PROFILES = new Set(['staging', 'production']);

/**
 * The pins for this build, or an empty list when the profile is unpinned.
 *
 * @param {{ profile?: string }} props
 * @param {Record<string, string | undefined>} environment
 * @returns {string[]}
 */
function pinsFor(props, environment) {
  if (!PINNED_PROFILES.has(props.profile ?? 'development')) return [];

  const pins = (environment['JEIGER_TLS_PINS'] ?? '')
    .split(',')
    .map((pin) => pin.trim())
    .filter((pin) => pin.length > 0);

  if (pins.length < MINIMUM_PINS) {
    throw new Error(
      `JEIGER_TLS_PINS must list at least ${MINIMUM_PINS} base64 SHA-256 SPKI digests for the ` +
        `"${props.profile}" profile: a single pin means the next certificate rotation bricks ` +
        'every installed copy of the app, and the fix is a store release. The second pin should ' +
        'be the next key or the issuing CA. Got ' +
        `${String(pins.length)}.`,
    );
  }

  // A duplicate is the failure this check exists to catch: it satisfies a
  // count and provides no backup at all.
  if (new Set(pins).size !== pins.length) {
    throw new Error('JEIGER_TLS_PINS contains a duplicate; a repeated pin is not a backup pin.');
  }

  return pins;
}

/**
 * The `NSPinnedDomains` value for `Info.plist`.
 *
 * `NSIncludesSubdomains` is on so `api.jeiger.com` covers a regional
 * subdomain, and the pins are `NSPinnedLeafIdentities`. Both ATS keys hold SPKI
 * digests — a certificate reissued for the same key matches either way — and
 * what differs is **which certificate** must match: `NSPinnedCAIdentities`
 * matches only a CA or sub-CA in the chain, `NSPinnedLeafIdentities` the leaf
 * ("If you specify both, ATS requires a match in each category", Apple's
 * `NSPinnedDomains`). The recipe above hashes the server's **leaf** key, so
 * until TASK-109a2's MASVS run these pins sat under the CA key and would have
 * failed every pinned request on iOS.
 *
 * @param {string[]} pins
 * @param {string[]} hosts
 */
function pinnedDomains(pins, hosts = PINNED_HOSTS) {
  /** @type {Record<string, unknown>} */
  const domains = {};
  for (const host of hosts) {
    domains[host] = {
      NSIncludesSubdomains: true,
      NSPinnedLeafIdentities: pins.map((pin) => ({ 'SPKI-SHA256-BASE64': pin })),
    };
  }
  return domains;
}

/**
 * `network_security_config.xml`, as a string.
 *
 * `cleartextTrafficPermitted="false"` is part of the same decision: a pinned
 * build that would still accept plain HTTP to the same host has pinned nothing,
 * because a downgrade skips TLS entirely.
 *
 * `expiration` is deliberately absent. An expired pin-set stops being enforced
 * — which is Android's escape hatch against exactly the bricking problem above,
 * and is also a pin that silently switches itself off. The backup pin is the
 * answer used here instead.
 *
 * @param {string[]} pins
 * @param {string[]} hosts
 */
function networkSecurityConfig(pins, hosts = PINNED_HOSTS) {
  const domains = hosts
    .map((host) => `        <domain includeSubdomains="true">${host}</domain>`)
    .join('\n');
  const pinTags = pins.map((pin) => `        <pin digest="SHA-256">${pin}</pin>`).join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<!--
  Generated by plugins/with-tls-pinning.js. Do not edit: \`expo prebuild\`
  rewrites it from JEIGER_TLS_PINS.
-->
<network-security-config>
    <domain-config cleartextTrafficPermitted="false">
${domains}
        <pin-set>
${pinTags}
        </pin-set>
    </domain-config>
</network-security-config>
`;
}

/**
 * @param {import('expo/config').ExpoConfig} config
 * @param {{ profile?: string }} [props]
 */
const withTlsPinning = (config, props = {}) => {
  const pins = pinsFor(props, process.env);
  // An unpinned profile is a no-op rather than a plugin that writes an empty
  // pin-set: an empty `<pin-set>` is a *failing* pin-set on Android, so writing
  // one "harmlessly" would break every development build.
  if (pins.length === 0) return config;

  let pinned = withInfoPlist(config, (mod) => {
    const ats = /** @type {Record<string, unknown>} */ (
      mod.modResults['NSAppTransportSecurity'] ?? {}
    );
    ats['NSPinnedDomains'] = pinnedDomains(pins);
    mod.modResults['NSAppTransportSecurity'] = ats;
    return mod;
  });

  pinned = withDangerousMod(pinned, [
    'android',
    (mod) => {
      const target = join(mod.modRequest.projectRoot, NETWORK_SECURITY_CONFIG_PATH);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, networkSecurityConfig(pins), 'utf8');
      return mod;
    },
  ]);

  pinned = withAndroidManifest(pinned, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$[MANIFEST_ATTRIBUTE] = '@xml/network_security_config';
    // Belt and braces with the XML above: the manifest attribute is what an
    // auditor greps for, and a build tool that merged a library manifest
    // permitting cleartext would otherwise win.
    application.$['android:usesCleartextTraffic'] = 'false';
    return mod;
  });

  return pinned;
};

module.exports = withTlsPinning;
module.exports.default = withTlsPinning;
module.exports.pinsFor = pinsFor;
module.exports.pinnedDomains = pinnedDomains;
module.exports.networkSecurityConfig = networkSecurityConfig;
module.exports.PINNED_HOSTS = PINNED_HOSTS;
module.exports.MINIMUM_PINS = MINIMUM_PINS;
module.exports.NETWORK_SECURITY_CONFIG_PATH = NETWORK_SECURITY_CONFIG_PATH;
