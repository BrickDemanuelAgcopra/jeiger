/**
 * The port a module implements to seed its own tables in staging.
 *
 * P41 · TASK-041a · PDD §19 step 1.
 *
 * ## Why a port and not a script that knows every table
 *
 * The same reason `DataRightsContributor` is one. A single `seed-staging.ts`
 * that inserted locations, categories, entitlements, users, media, products and
 * role grants would have to know the columns of nine modules' tables — which is
 * the thing CLAUDE.md forbids outright ("never import another module's
 * repository or read its tables"), and which rots in a particular way: every
 * later prompt that adds a table would have to remember to edit a file in
 * somebody else's module, and **nothing would fail if it did not**. The
 * environment would simply be missing that data, which looks exactly like a
 * feature that is not finished.
 *
 * So a module that owns seedable staging data registers a contributor in its own
 * `onModuleInit`, and the seed runs whatever registered.
 *
 * ## `needs` is what stops a silent half-seed
 *
 * Contributors are not independent: the RBAC grants need the user ids the
 * identity contributor made, the business listings need a location and a
 * category, and the products need media rows. Ordering alone would let a
 * contributor read a `get()` that returns `undefined`, insert a row with a null
 * where a subject should be, and report success. So each contributor declares
 * the ledger kinds it reads, and {@link StagingSeedRegistry} refuses to run it
 * — naming the contributor and the kind — when they are not there.
 */

import type { StagingSeedLedger } from './staging-seed.ledger.js';

/** What one contributor wrote, per table. Zero is a legitimate answer on a rerun. */
export interface StagingSeedOutcome {
  /**
   * Rows **written**, keyed by table name.
   *
   * "Written" rather than "inserted", and the distinction is not pedantry: some
   * contributors insert (accounts, listings) and some upsert declaratively on
   * every run (the flag states, the config rows, the entitlement matrix). A field
   * called `inserted` that reported five refreshed locations on a rerun would be
   * the kind of quiet lie that makes an operator hunt for a duplicate fixture
   * that does not exist.
   */
  readonly written: Readonly<Record<string, number>>;
  /**
   * Work this contributor deliberately did **not** do, and why.
   *
   * The seed has real gaps that are not defects: a `group.*` role cannot be
   * granted because no `groups` table exists until P42, so the account is
   * created and the grant waits. A contributor that silently skipped it would
   * leave "why does this account have no role?" for somebody to rediscover, and
   * one that threw would fail every staging release for a reason that is not a
   * failure. Each entry names the prompt that closes it.
   */
  readonly deferred?: Readonly<Record<string, string>>;
}

export interface StagingSeedContributor {
  /** For the log line and the report. One per module; unique. */
  readonly name: string;

  /**
   * When it runs, ascending. Gaps of ten, so a contributor can be inserted
   * between two existing ones without renumbering anything.
   *
   * Order alone is not the dependency mechanism — `needs` is. This decides the
   * sequence; `needs` decides whether the sequence was right.
   */
  readonly order: number;

  /**
   * The ledger kinds this contributor reads. Checked before it runs.
   *
   * Empty for a contributor that depends on nothing, which is most of them.
   */
  readonly needs?: readonly string[];

  /**
   * Write this module's staging data. **Must be idempotent**: `db:seed:staging`
   * is run on every release by the chart's post-install hook, and a second run
   * has to leave the same fixture rather than a second copy of it.
   *
   * Publish anything another contributor needs to the ledger.
   */
  seed(ledger: StagingSeedLedger): Promise<StagingSeedOutcome>;
}
