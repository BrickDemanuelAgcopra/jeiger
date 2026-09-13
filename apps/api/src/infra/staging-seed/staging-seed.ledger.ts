/**
 * The ids one contributor made, for the next one to use.
 *
 * P41 · TASK-041a.
 *
 * The RBAC contributor has to grant `business.owner` **on a business**, and the
 * business contributor is the only thing that knows that business's id. Without
 * something in between, one of two bad shapes follows: either `rbac` queries the
 * `businesses` table (a module reading another module's table — forbidden), or
 * the ids are constants duplicated in both files (which drift, and the drift is
 * a grant on a business that does not exist).
 *
 * So contributors publish handles by `kind` and `key`, and read them the same
 * way. `kind` is deliberately a plain string rather than a union: the alternative
 * is a central enum every module edits, which is the coupling this exists to
 * avoid. What keeps it honest is {@link StagingSeedContributor.needs} — a
 * contributor declares the kinds it reads and the registry refuses to run it
 * when they are absent, so a typo is a named failure rather than an
 * `undefined`.
 */

/** Thrown when a contributor reads a handle that is not there. */
export class MissingSeedHandleError extends Error {
  constructor(
    readonly kind: string,
    readonly key: string,
  ) {
    super(
      `The staging seed has no "${kind}" handle named "${key}". ` +
        'Either the contributor that publishes it did not run, or it published a different key.',
    );
    this.name = 'MissingSeedHandleError';
  }
}

export class StagingSeedLedger {
  private readonly handles = new Map<string, Map<string, string>>();

  /** Publish an id. Re-publishing the same key replaces it — a rerun is not a duplicate. */
  put(kind: string, key: string, id: string): void {
    let bucket = this.handles.get(kind);
    if (bucket === undefined) {
      bucket = new Map<string, string>();
      this.handles.set(kind, bucket);
    }
    bucket.set(key, id);
  }

  /**
   * Read an id, or throw.
   *
   * A throw rather than `undefined` because every call site wants the id and
   * none of them can do anything useful without it — and an `undefined` that
   * reaches an `INSERT` becomes a null column, which is a fixture that looks
   * seeded and is not.
   */
  get(kind: string, key: string): string {
    const id = this.handles.get(kind)?.get(key);
    if (id === undefined) throw new MissingSeedHandleError(kind, key);
    return id;
  }

  /** Every key published under a kind, in insertion order. */
  keysOf(kind: string): readonly string[] {
    return [...(this.handles.get(kind)?.keys() ?? [])];
  }

  /** Whether a kind has any handle at all — what the registry's `needs` check asks. */
  has(kind: string): boolean {
    return (this.handles.get(kind)?.size ?? 0) > 0;
  }
}
