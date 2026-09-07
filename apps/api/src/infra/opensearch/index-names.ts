/**
 * The five search indexes (ADR-004) and how their names are built.
 *
 * Every name is prefixed with `OPENSEARCH_INDEX_PREFIX` so a developer laptop,
 * CI and staging can share a cluster without one reindex wiping another's data.
 * The prefix is an environment value; the suffixes are fixed here so a typo
 * cannot create a second, empty `prodcut_index` that queries silently miss.
 */

/** ADR-004: "business_index, product_index, group_index, event_index, people_index". */
export type SearchIndex = 'business' | 'product' | 'group' | 'event' | 'people';

export const SEARCH_INDEXES = [
  'business',
  'product',
  'group',
  'event',
  'people',
] as const satisfies readonly SearchIndex[];

/** `jeiger_local` + `business` → `jeiger_local_business_index`. */
export function indexName(prefix: string, index: SearchIndex): string {
  return `${prefix}_${index}_index`;
}

/** The index-template name that owns `indexName(prefix, index)`. */
export function indexTemplateName(prefix: string, index: SearchIndex): string {
  return `${prefix}_${index}_template`;
}

/**
 * The pattern a template claims.
 *
 * Deliberately `<name>*` rather than exactly `<name>`: the reindex strategy
 * (P21) writes to `..._index-2026-09-06` and moves an alias, so the template
 * has to match the dated concrete indexes too.
 */
export function indexPattern(prefix: string, index: SearchIndex): string {
  return `${indexName(prefix, index)}*`;
}

/** Every index this deployment owns — what a full reindex or a teardown iterates. */
export function allIndexNames(prefix: string): string[] {
  return SEARCH_INDEXES.map((index) => indexName(prefix, index));
}
