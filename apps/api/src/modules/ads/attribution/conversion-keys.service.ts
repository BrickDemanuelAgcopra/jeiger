/**
 * An organization's Conversion API keys (P101d · `ADS-3`; ADR-144).
 *
 * The outbound webhook secret's recipe (P91c, ADR-120) for a body that comes
 * in rather than goes out: a CSPRNG secret with a recognisable prefix,
 * **shown once** at creation, kept only **sealed** through `CREDENTIAL_VAULT`
 * (AAD `ad_conversion_keys.secret`) because every report is verified with it.
 * The key's id travels in a header beside the signature, so the server never
 * tries one secret after another. At most
 * `ads.offline_attribution.maxConversionKeys` are active at once — two by
 * default, so a rotation can overlap — and revoking is never gated.
 */

import { Inject, Injectable } from '@nestjs/common';
import { AD_CONVERSION_SECRET_PREFIX } from '@jeiger/contracts';

import { mintPrefixedSecret } from '../../../common/bearer-token.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  CREDENTIAL_VAULT,
  type CredentialVault,
} from '../../identity/crypto/credential-vault.port.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AttributionStore, type ConversionKeyRow } from './attribution.store.js';

/** How much of a secret a person sees again: the prefix and four characters. */
const HINT_LENGTH = AD_CONVERSION_SECRET_PREFIX.length + 4;

@Injectable()
export class ConversionKeysService {
  constructor(
    private readonly store: AttributionStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
  ) {}

  async list(organizationId: string): Promise<ConversionKeyRow[]> {
    return this.store.keysOf(organizationId);
  }

  /** A new key and its secret — the only time the secret is ever returned. */
  async create(
    organizationId: string,
  ): Promise<{ readonly key: ConversionKeyRow; readonly secret: string }> {
    if (!(await this.flags.isOn('ads_offline_attribution'))) {
      throw new AdsRejectedError('attribution_unavailable', 'The Conversion API is not available.');
    }
    const { maxConversionKeys } = await this.config.get('ads.offline_attribution');
    if ((await this.store.activeKeyCount(organizationId)) >= maxConversionKeys) {
      throw new AdsRejectedError(
        'too_many_keys',
        `Revoke a key first: at most ${String(maxConversionKeys)} may be active.`,
        { max: maxConversionKeys },
      );
    }
    const minted = mintPrefixedSecret(AD_CONVERSION_SECRET_PREFIX);
    const key = await this.store.insertKey(
      organizationId,
      this.vault.seal('ad_conversion_keys.secret', minted.token),
      minted.token.slice(0, HINT_LENGTH),
    );
    return { key, secret: minted.token };
  }

  async revoke(organizationId: string, keyId: string): Promise<void> {
    if (await this.store.revokeKey(organizationId, keyId)) return;
    const key = await this.store.findKey(keyId);
    // Another organization's key is the same 404 as none; an already revoked one is done.
    if (key?.organizationId !== organizationId) {
      throw new AdsRejectedError('not_found', 'There is no such key.');
    }
  }
}
