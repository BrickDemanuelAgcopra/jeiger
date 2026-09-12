/**
 * The before/after diff the Audit Logs console renders (`CFG-2`, feature map
 * §38 "Immutable audit log of every admin action").
 *
 * Pure and client-safe, so the viewer can render it and `test/unit/audit-diff.
 * test.ts` can hold it to its edge cases without a server.
 *
 * ## It knows none of the shapes, and must not
 *
 * `admin_audit.before_json` and `after_json` hold a config value (a number, a
 * string, an array of country codes), a flag's whole record (state, rollout
 * percentage, a targeting object), a role grant, an enforcement decision — and
 * whatever the next task audits. `AuditService` passes them through untouched
 * and so does this: it walks whatever it is given and compares structurally.
 *
 * A viewer that parsed `before` against a per-action schema would stop
 * rendering the moment somebody audited something new, which is precisely when
 * an auditor most needs to see it.
 *
 * ## One level of object, then whole values
 *
 * A flag's `targeting` is `{ countries: [...], platforms: [...] }`, and showing
 * "targeting changed" tells an auditor nothing while showing every leaf of a
 * deeply nested value would bury the change. So: objects are walked to their
 * keys, and anything that is not a plain object — an array, a scalar, `null` —
 * is compared and shown whole.
 *
 * That is a judgement about the data this platform actually audits rather than
 * a general-purpose differ, which is why it lives here and not in a package.
 */

export type AuditChange = 'added' | 'removed' | 'changed' | 'unchanged';

export interface AuditDiffRow {
  /** `state`, `targeting.countries`, or `''` for a value with no shape of its own. */
  readonly path: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly change: AuditChange;
}

/**
 * The rows a diff renders as.
 *
 * Order is stable and deliberate: the keys of `before` in their own order
 * first, then keys only `after` has. An auditor comparing two entries should
 * not have to re-find a row because a key moved.
 */
export function auditDiff(before: unknown, after: unknown): readonly AuditDiffRow[] {
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = [...Object.keys(before), ...Object.keys(after).filter((key) => !(key in before))];

    return keys.map((key) => {
      const hadBefore = key in before;
      const hasAfter = key in after;

      return {
        path: key,
        before: before[key],
        after: after[key],
        change: changeOf(hadBefore, hasAfter, before[key], after[key]),
      };
    });
  }

  /*
   * A creation or a deletion of a whole value — the common case for a config
   * row, whose `before` is `null` the first time an administrator sets it.
   * One row, no path, so the viewer renders "null → 5" rather than inventing a
   * field name the data does not have.
   */
  return [
    {
      path: '',
      before,
      after,
      change: changeOf(before !== undefined, after !== undefined, before, after),
    },
  ];
}

function changeOf(
  hadBefore: boolean,
  hasAfter: boolean,
  before: unknown,
  after: unknown,
): AuditChange {
  if (!hadBefore && hasAfter) return 'added';
  if (hadBefore && !hasAfter) return 'removed';
  return valuesEqual(before, after) ? 'unchanged' : 'changed';
}

/**
 * Structural equality, deep.
 *
 * `JSON.stringify` would be shorter and would call `{a:1,b:2}` different from
 * `{b:2,a:1}` — which happens whenever a value makes a round trip through a
 * different serialiser, and would show an auditor a change that did not happen.
 */
export function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;

  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length && left.every((item, index) => valuesEqual(item, right[index]))
    );
  }

  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left);
    if (leftKeys.length !== Object.keys(right).length) return false;
    return leftKeys.every((key) => key in right && valuesEqual(left[key], right[key]));
  }

  return false;
}

/**
 * How a value is shown in a cell.
 *
 * Rendered as **text**, always — never as markup. Both sides of a diff can hold
 * anything an administrator typed into a config editor, and a console that
 * interpreted it would be the one place in the platform where stored input is
 * executed. React escapes what this returns; this function only decides how it
 * reads.
 */
export function formatAuditValue(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'string') return value.length === 0 ? '(empty)' : value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }

  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    // A circular value cannot come out of `jsonb`, but a viewer that threw on
    // one row would hide every row after it.
    return '(unrenderable)';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
