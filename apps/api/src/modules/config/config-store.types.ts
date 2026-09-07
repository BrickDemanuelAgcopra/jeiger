/**
 * The `ConfigStore` boundary: what other modules see, and what it throws.
 *
 * Declared as an interface so a module in a later prompt depends on the
 * capability rather than on this folder's class (CLAUDE.md, Backend: modules
 * talk through service interfaces), and so a unit test elsewhere can supply a
 * two-line stub instead of a Redis and a database.
 */

import type { ConfigKey, ConfigScopeToken, ConfigValueOf, ConfigContext } from '@jeiger/contracts';

/**
 * A key that has no row anywhere in the chain *and* no catalogued default.
 *
 * These are the `CONFIG_KEYS_WITHOUT_DEFAULT` entries — the values the design
 * documents leave open (a tax rate, a ranking weight, an AI model). Throwing is
 * the point: the alternative is a zero or an empty object silently standing in
 * for a decision nobody has made.
 */
export class ConfigValueUnavailableError extends Error {
  constructor(readonly key: string) {
    super(
      `No value for configuration key "${key}" at any scope, and the catalogue declares no default. ` +
        'An administrator must set it (see CONFIG_KEYS_WITHOUT_DEFAULT).',
    );
    this.name = 'ConfigValueUnavailableError';
  }
}

/** A write whose value does not satisfy the key's schema. */
export class ConfigValueInvalidError extends Error {
  constructor(
    readonly key: string,
    readonly issues: readonly { path: string; message: string }[],
  ) {
    super(`Value for configuration key "${key}" is not valid for its schema.`);
    this.name = 'ConfigValueInvalidError';
  }
}

/** One stored row, as `/admin/config` renders it. */
export interface ConfigRow {
  readonly key: string;
  readonly scope: ConfigScopeToken;
  readonly value: unknown;
  readonly updatedBy: string | null;
  readonly updatedAt: string;
}

export interface ConfigReader {
  /**
   * Resolve one key for one audience.
   *
   * Typed per key through `ConfigValueOf`, so `get('rps.best_of')` is
   * `Promise<number>` and an uncatalogued key is a compile error rather than a
   * runtime `undefined`.
   */
  get<TKey extends ConfigKey>(key: TKey, context?: ConfigContext): Promise<ConfigValueOf<TKey>>;
}
