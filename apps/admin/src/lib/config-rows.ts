/**
 * What one Global Settings row lists after its own save or removal (TASK-161).
 *
 * The editor used to `revalidatePath` its page, and a Server Action that
 * revalidates re-renders the **whole** current page into its answer: on
 * Global Settings that is ~600 rows and ~1,170 forms re-reconciled and
 * re-styled for one changed value — 16 s per save on a hosted CI runner, more
 * than the spec's 30 s on a slower one. So each action answers with what it
 * changed and the row applies it here; the audit viewer and the "history"
 * link read the API fresh on their own visit.
 *
 * Not `server-only`: the row (a client component) calls it, and a test holds
 * it to both answers.
 */

import type { ConfigScopeToken } from '@jeiger/contracts';

import type { ConfigRow } from '@/lib/server/config';

/** What a successful write tells its row. */
export type ConfigWriteResult =
  | {
      readonly kind: 'set';
      readonly key: string;
      readonly scope: ConfigScopeToken;
      /** The key's rows as the API answered the `PUT` — every scope, not just this one. */
      readonly rows: readonly ConfigRow[];
    }
  | { readonly kind: 'cleared'; readonly key: string; readonly scope: ConfigScopeToken };

/**
 * The rows after `result`.
 *
 * A save takes the API's own list, so a row another operator added at a
 * different scope appears too. A removal answers 204 with no body, so the one
 * scope it removed is dropped and the rest are kept as they were.
 */
export function rowsAfter(
  rows: readonly ConfigRow[],
  result: ConfigWriteResult,
): readonly ConfigRow[] {
  if (result.kind === 'set') return result.rows;
  return rows.filter((row) => row.scope !== result.scope);
}
