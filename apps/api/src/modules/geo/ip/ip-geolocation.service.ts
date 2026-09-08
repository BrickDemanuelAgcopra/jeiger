/**
 * "Where did this request come from?" (`GEO-2`).
 *
 * Two config rows decide everything, exactly as `CaptchaService`'s two do:
 * `geo.ip_provider` picks the adapter (or `none`) and `geo.ip_headers` names
 * the headers the shipped one reads.
 *
 * **It fails to `UNLOCATED`, not to a guess**, and that is the fail-closed
 * direction here rather than the fail-open one. An unlocatable caller is denied
 * every geo-restricted capability by `evaluateGeoFeatureRules` and
 * `evaluateEligibility`, so a misconfigured edge or an unreadable config row
 * makes restricted features *unavailable*. The alternative — inventing a
 * country — would make a market restriction bypassable by breaking the thing
 * that reports the country.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { IpGeolocationProviderName, IpHeaderMap } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { HeaderIpGeolocationProvider, NullIpGeolocationProvider } from './header-ip.adapter.js';
import {
  UNLOCATED,
  type IpGeolocation,
  type IpGeolocationProvider,
  type RequestHeaders,
} from './ip-geolocation.types.js';

@Injectable()
export class IpGeolocationService {
  private readonly logger = new Logger(IpGeolocationService.name);

  /**
   * Rebuilt when the header map changes, keyed by the serialised map.
   *
   * A cache of one, because the adapter is a couple of strings and the config
   * value it is built from is itself already cached — but rebuilding it on
   * every request would allocate a class per gated action for no reason.
   */
  private cached:
    { readonly signature: string; readonly provider: IpGeolocationProvider } | undefined;

  constructor(private readonly config: ConfigStore) {}

  async locate(headers: RequestHeaders): Promise<IpGeolocation> {
    let provider: IpGeolocationProvider;
    try {
      provider = await this.activeProvider();
    } catch (error) {
      this.logger.error(
        'the IP geolocation settings could not be read, so this request is unlocated: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return UNLOCATED;
    }

    return provider.locate(headers);
  }

  /* ---------------------------------------------------------------- private */

  private async activeProvider(): Promise<IpGeolocationProvider> {
    const name: IpGeolocationProviderName = await this.config.get('geo.ip_provider');
    if (name === 'none') return new NullIpGeolocationProvider();

    const headerNames: IpHeaderMap = await this.config.get('geo.ip_headers');
    const signature = `${name}:${JSON.stringify(headerNames)}`;

    if (this.cached?.signature === signature) return this.cached.provider;

    const provider = new HeaderIpGeolocationProvider(headerNames);
    this.cached = { signature, provider };
    return provider;
  }
}
