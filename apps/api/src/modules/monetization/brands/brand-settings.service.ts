/**
 * A brand's theme and feature set, and what a storefront is drawn with
 * (TASK-107a · `MON-4`; feature map §39 "theme, feature set"; ADR-011 §4).
 *
 * There is no settings table of the brand's own: a theme value is a
 * `brand:<slug>` `config` row, written through `ConfigStore.set` (validated by
 * the key's schema, audited, cache-invalidated) — the scope P07 reserved for
 * exactly this. The operator may write only `BRAND_OPERATOR_SETTINGS` and the
 * feature set (`brand.disabled_features`); every other override for a brand is
 * JEIGER's, at `/admin/config` (PRD §12 q1172).
 */

import { Injectable } from '@nestjs/common';
import {
  BRAND_FEATURE_SET_KEY,
  BRAND_OPERATOR_SETTINGS,
  formatConfigScope,
  isBrandOperatorSetting,
  type BrandFeatureSet,
  type BrandPresentation,
  type BrandSetting,
  type BrandSettings,
  type ConfigScopeToken,
  type FlagKey,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueInvalidError } from '../../config/config-store.types.js';
import type { DirectoryBrand } from './brand-directory.service.js';
import { BrandRejectedError, type BrandRow } from './brands.types.js';

function scopeOf(brand: BrandRow): ConfigScopeToken {
  return formatConfigScope({ kind: 'brand', value: brand.slug });
}

@Injectable()
export class BrandSettingsService {
  constructor(private readonly config: ConfigStore) {}

  async settings(brand: BrandRow): Promise<BrandSettings> {
    const scope = scopeOf(brand);
    const items: BrandSetting[] = await Promise.all(
      BRAND_OPERATOR_SETTINGS.map(async (key) => {
        const [rows, value] = await Promise.all([
          this.config.rowsFor(key),
          this.config.get(key, { brandId: brand.slug }),
        ]);
        return { key, overridden: rows.some((row) => row.scope === scope), value };
      }),
    );
    return { brandId: brand.id, items };
  }

  async set(brand: BrandRow, key: string, value: unknown, actorId: string): Promise<BrandSettings> {
    const setting = this.operatorSetting(brand, key);
    await this.write(setting, scopeOf(brand), value, actorId);
    return this.settings(brand);
  }

  /** Back to the core's value. Removing a row that is not there is not an error. */
  async reset(brand: BrandRow, key: string, actorId: string): Promise<BrandSettings> {
    const setting = this.operatorSetting(brand, key);
    await this.config.remove(setting, scopeOf(brand), actorId);
    return this.settings(brand);
  }

  async featureSet(brand: BrandRow): Promise<BrandFeatureSet> {
    const disabled = await this.config.get(BRAND_FEATURE_SET_KEY, { brandId: brand.slug });
    return { brandId: brand.id, disabled: [...disabled] };
  }

  async setFeatureSet(
    brand: BrandRow,
    disabled: readonly FlagKey[],
    actorId: string,
  ): Promise<BrandFeatureSet> {
    this.writable(brand);
    await this.write(BRAND_FEATURE_SET_KEY, scopeOf(brand), [...disabled], actorId);
    return this.featureSet(brand);
  }

  /**
   * `GET /brand`: the storefront's name, logo, favicon and colours — the
   * brand's own rows over the core's, then the catalogued defaults.
   */
  async presentation(brand: DirectoryBrand | null): Promise<BrandPresentation> {
    const context = { brandId: brand?.slug };
    const [siteName, logoUrl, faviconUrl, colors] = await Promise.all([
      this.config.get('site.name', context),
      this.config.get('site.logo_url', context),
      this.config.get('site.favicon_url', context),
      this.config.get('site.brand_colors', context),
    ]);
    return {
      brand: brand === null ? null : { slug: brand.slug, name: brand.name },
      siteName,
      logoUrl,
      faviconUrl,
      colors,
    };
  }

  private operatorSetting(brand: BrandRow, key: string): (typeof BRAND_OPERATOR_SETTINGS)[number] {
    if (!isBrandOperatorSetting(key)) {
      throw new BrandRejectedError(
        'not_operator_setting',
        'A brand’s operator sets its name, logo, favicon and colours only.',
      );
    }
    this.writable(brand);
    return key;
  }

  private writable(brand: BrandRow): void {
    if (brand.state === 'retired') {
      throw new BrandRejectedError('invalid_transition', 'A retired brand never changes.');
    }
  }

  private async write(
    key: (typeof BRAND_OPERATOR_SETTINGS)[number] | typeof BRAND_FEATURE_SET_KEY,
    scope: ConfigScopeToken,
    value: unknown,
    actorId: string,
  ): Promise<void> {
    try {
      await this.config.set(key, scope, value, actorId);
    } catch (error) {
      if (error instanceof ConfigValueInvalidError) {
        throw new BrandRejectedError('invalid', error.message, error.issues);
      }
      throw error;
    }
  }
}
