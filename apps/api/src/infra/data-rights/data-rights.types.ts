/**
 * The port a module implements to answer for the personal data it holds
 * (`AUTH-6`, PDD §15 Compliance).
 *
 * **One interface with both halves, deliberately.** Erasing a person's data and
 * exporting it are the two sides of the same obligation, and a module that can
 * do one and not the other is a compliance gap nobody would notice: an export
 * that quietly omits a module's rows and an erasure that quietly leaves them
 * are the same bug seen from two directions. Making them one interface means a
 * module cannot implement one and forget the other — the compiler asks for
 * both.
 *
 * Declared here rather than as a class in `modules/identity` for the reason
 * every other cross-module port is: a module registers a capability, and the
 * module that *runs* the sweep never learns which tables anyone else owns
 * (CLAUDE.md, Backend).
 */

/** What one contributor removed, so the erasure receipt can say so. */
export interface ErasureOutcome {
  /** Rows, documents or objects removed, per store. Zero is a legitimate answer. */
  readonly removed: Readonly<Record<string, number>>;
}

/**
 * One module's answer to the two data-subject questions.
 *
 * Both methods must be **idempotent and side-effect-free with respect to each
 * other**: a redelivered erasure job runs `erase` again and has to succeed with
 * nothing left to do, and an export must never mutate anything.
 */
export interface DataRightsContributor {
  /** For the log line, the receipt, and the key this module's export lands under. */
  readonly name: string;

  /**
   * Remove everything this module holds about the person.
   *
   * Idempotent: a transient failure halfway through must leave an account that
   * can finish being erased on the retry, not one that can never finish.
   */
  erase(userId: string): Promise<ErasureOutcome>;

  /**
   * Everything this module holds about the person, as JSON.
   *
   * Lands in the export document under `modules[name]`. The module owns the
   * shape and validates it — see `DataExportManifestSchema` for why the
   * top-level schema does not try to.
   */
  exportFor(userId: string): Promise<unknown>;
}
