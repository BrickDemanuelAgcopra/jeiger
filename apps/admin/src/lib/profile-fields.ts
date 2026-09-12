/**
 * Pure helpers over the profile field catalogue (`PROF-3`, `TAX-2`).
 *
 * Separate from `lib/server/profiles.ts` because they are functions over an
 * array: no fetch, no cookie, no environment. Behind `server-only` they would
 * be unreachable from a Client Component and untestable in a plain Vitest
 * process, and neither of those is true of a sort.
 */

import type { ProfileField } from '@jeiger/contracts';

/**
 * The fields grouped by the section a client renders them under.
 *
 * Feature map §2's own rows — Basics, Lifestyle, Interests, Prompts — and the
 * order is `position` within each, which is the order a profile form shows
 * them in. Grouping in the console the way the product groups them is what
 * makes "why is this field above that one" answerable by looking.
 */
export function bySection(
  fields: readonly ProfileField[],
): ReadonlyMap<string, readonly ProfileField[]> {
  const groups = new Map<string, ProfileField[]>();

  for (const field of fields.toSorted((left, right) => left.position - right.position)) {
    const existing = groups.get(field.section);
    if (existing === undefined) groups.set(field.section, [field]);
    else existing.push(field);
  }

  return groups;
}

/**
 * The catalogues a field can draw its options from, as the fields declare them.
 *
 * The Prompts & Opening Moves screen edits `catalog_items`, and knowing which
 * fields consume a catalogue is what tells an operator that emptying
 * `opening_moves` empties a field that is *mandatory* in Canada. The mapping is
 * derived from the fields rather than hard-coded, so a field re-pointed at
 * another catalogue moves its warning with it.
 */
export function catalogConsumers(
  fields: readonly ProfileField[],
): ReadonlyMap<string, readonly ProfileField[]> {
  const byCatalog = new Map<string, ProfileField[]>();

  for (const field of fields) {
    if (field.options.source !== 'catalog') continue;
    const existing = byCatalog.get(field.options.catalog);
    if (existing === undefined) byCatalog.set(field.options.catalog, [field]);
    else existing.push(field);
  }

  return byCatalog;
}
