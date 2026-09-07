/**
 * Who JEIGER says it is to an authenticator (`AUTH-4`).
 *
 * WebAuthn binds every credential to a **relying-party id** — a registrable
 * domain — and will only release it to an origin under that domain. Three
 * values follow from that and all three have to be right or nothing works:
 *
 * - `rpId` — what the passkey is scoped to. **Changing it invalidates every
 *   passkey already registered**, because no authenticator will hand a
 *   credential to a different RP. That is why it is one explicit config value
 *   rather than something inferred from the request's `Host` header: a request
 *   arriving through a second hostname would otherwise silently mint
 *   credentials nobody can use from the first.
 * - `origins` — the exact origins an assertion may claim to come from. The
 *   verification compares `clientDataJSON.origin` against this list, and it is
 *   what stops an attacker's page on another domain relaying an assertion.
 *   Native apps do not send an `https://` origin at all (Android sends
 *   `android:apk-key-hash:…`), which is why this is a list a deployment states
 *   rather than one string.
 * - `rpName` — what the authenticator's prompt shows the user.
 *
 * **All three are derived when the config row leaves them empty**, from
 * `notification.web_base_url` and `site.name` — the two rows that already say
 * where this brand lives and what it is called. That is what makes a fresh
 * checkout and a preview environment work with no extra configuration, while a
 * deployment that serves a second domain or ships mobile apps writes the row.
 *
 * The derivation deliberately does **not** try to compute a registrable domain
 * by stripping labels: "the registrable domain of `a.b.co.uk`" needs the Public
 * Suffix List, and getting it wrong produces credentials that verify in
 * development and vanish in production. The host of the base URL *is* a valid
 * RP id for any origin at that host, which is the case the derivation covers;
 * anything broader is a decision a deployment states.
 */

import { Injectable, Logger } from '@nestjs/common';

import { ConfigStore } from '../../config/config-store.service.js';

/** The resolved relying party, as `@simplewebauthn/server` wants it. */
export interface RelyingParty {
  readonly rpId: string;
  readonly rpName: string;
  readonly origins: readonly string[];
}

@Injectable()
export class WebAuthnRelyingParty {
  private readonly logger = new Logger(WebAuthnRelyingParty.name);

  constructor(private readonly config: ConfigStore) {}

  async resolve(country?: string | null): Promise<RelyingParty> {
    const scope = country === null || country === undefined ? {} : { region: country };
    const [configured, baseUrl, siteName] = await Promise.all([
      this.config.get('auth.webauthn', scope),
      this.config.get('notification.web_base_url', scope),
      this.config.get('site.name', scope),
    ]);

    const derived = deriveFrom(baseUrl);
    const rpId = configured.rpId.length > 0 ? configured.rpId : derived.host;
    const origins =
      configured.origins.length > 0 ? configured.origins : [derived.origin];

    if (rpId.length === 0) {
      // Only reachable from a malformed `notification.web_base_url`, which the
      // catalogue's `z.url()` already refuses on write — so this is the
      // pre-existing-row case, and it is worth one loud line rather than an
      // assertion failing later with "expectedRPID did not match".
      this.logger.error(
        'WebAuthn has no relying-party id: auth.webauthn.rpId is empty and ' +
          `notification.web_base_url ("${baseUrl}") has no host.`,
      );
    }

    return {
      rpId,
      rpName: configured.rpName.length > 0 ? configured.rpName : siteName,
      origins,
    };
  }
}

/** The host and the origin of the brand's web base URL. */
function deriveFrom(baseUrl: string): { host: string; origin: string } {
  try {
    const url = new URL(baseUrl);
    return { host: url.hostname, origin: url.origin };
  } catch {
    return { host: '', origin: '' };
  }
}
