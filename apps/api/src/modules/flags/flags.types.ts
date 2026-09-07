/**
 * The `FlagsService` boundary: what other modules see, and what it throws.
 *
 * Declared as an interface for the same reason `ConfigReader` is — a module in
 * a later prompt depends on the capability rather than on this folder's class
 * (CLAUDE.md, Backend: modules talk through service interfaces), and a unit test
 * elsewhere supplies a two-line stub instead of a Redis and a database.
 *
 * `FlagsReader` is deliberately the *whole* read surface: three methods, no
 * access to targeting rules. A module that could read `targeting_json` would
 * eventually branch on a country or a plan inside it, which is the thing
 * CLAUDE.md's absolute prohibitions forbid. Only `/admin/flags` sees rules, and
 * it goes through `FlagsService`'s admin methods.
 */

import type { FeatureKey, FlagContext, FlagKey, FlagRecord, FlagState } from '@jeiger/contracts';

/**
 * A write or a lookup naming a key that is not in `FLAG_KEYS`.
 *
 * Refusing is the point. The catalogue ships with the code that reads a flag, so
 * an uncatalogued key is either a typo or a row left behind by a rollback —
 * either way it gates nothing, and storing it would produce a flag manager entry
 * an administrator believes is doing something.
 */
export class FlagNotCataloguedError extends Error {
  constructor(readonly key: string) {
    super(
      `"${key}" is not a catalogued feature flag. A flag ships with the code that reads it ` +
        '(see FLAG_KEYS in @jeiger/contracts).',
    );
    this.name = 'FlagNotCataloguedError';
  }
}

/** One stored row, as `/admin/flags` renders it. */
export interface FlagRow extends FlagRecord {
  readonly key: string;
  readonly updatedBy: string | null;
  readonly updatedAt: string;
}

export interface FlagsReader {
  /** Is this flag on for this caller? PDD §6 step 1, by flag key. */
  isOn(key: FlagKey, context?: FlagContext): Promise<boolean>;

  /**
   * Every catalogued flag resolved for one caller.
   *
   * One call rather than N: `/flags/evaluate` and the client `can()` SDK both
   * want the whole set, and resolving them individually would be one Redis
   * round-trip per flag.
   */
  evaluateAll(context?: FlagContext): Promise<Record<string, boolean>>;

  /**
   * PDD §6 step 1, by *entitlement* feature key: false when any flag gating the
   * capability is off. True when no flag gates it — most capabilities are
   * governed by a plan alone.
   */
  allowsFeature(featureKey: FeatureKey, context?: FlagContext): Promise<boolean>;
}

/** What `/admin/flags` writes. */
export interface FlagWrite {
  readonly state: FlagState;
  readonly rolloutPct: number;
  readonly targeting: FlagRecord['targeting'];
}
