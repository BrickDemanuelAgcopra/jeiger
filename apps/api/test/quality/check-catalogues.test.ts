/**
 * A catalogue that feeds a CHECK constraint cannot change without a migration
 * that rewrites the constraint (P75 · TASK-075).
 *
 * Migrations build their CHECKs by interpolating a live catalogue —
 * `CHECK (owner_type IN (${list(MEDIA_OWNER_TYPES)}))` — which is correct for
 * the database the migration creates and silently wrong for every database
 * created earlier. A fresh test database always has every value, so no suite
 * can see the difference; staging did, at the Phase 3 gate, when a selfie
 * upload answered 500 because `media_owner_type_check` had never learned
 * `verification` (or, since P24, `conversation`). `WidenDriftedCatalogueChecks`
 * repairs the two that drifted.
 *
 * So the values each such catalogue held when its constraint was last written
 * are committed here, and this test fails when they differ from the catalogue.
 * Changing one means: add a migration that drops and re-adds the constraint
 * from the catalogue (`RpsBadgeKeys` and `WidenDriftedCatalogueChecks` are the
 * shape), then update the snapshot below in the same commit.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as contracts from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = join(import.meta.dirname, '../../src/migrations');

/**
 * Every `CHECK (col IN (${list(CATALOGUE)}))` a migration writes, by catalogue —
 * and (TASK-172) the array form, `CHECK (col <@ ARRAY[${list(CATALOGUE)}]::text[])`,
 * so a `text[]` column's catalogue is watched as closely as a `text` one's.
 */
function catalogueChecks(): Map<string, Set<string>> {
  const byCatalogue = new Map<string, Set<string>>();
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith('.ts'))) {
    const source = readFileSync(join(MIGRATIONS, file), 'utf8');
    for (const match of source.matchAll(
      /CONSTRAINT (\w+)\s+CHECK \(\s*\w+ (?:IN \(|<@ ARRAY\[)\$\{list\((\w+)\)\}(?:\)|\]::text\[\])\)/gu,
    )) {
      const [, constraint, catalogue] = match;
      if (constraint === undefined || catalogue === undefined) continue;
      const constraints = byCatalogue.get(catalogue) ?? new Set<string>();
      constraints.add(constraint);
      byCatalogue.set(catalogue, constraints);
    }
  }
  return byCatalogue;
}

/** Exported arrays only — a migration's own local list (a `PRE_P64_…`) is its own business. */
function catalogueValues(name: string): readonly string[] | undefined {
  const value = (contracts as Record<string, unknown>)[name];
  return Array.isArray(value) ? (value as readonly string[]) : undefined;
}

const SNAPSHOT_PATH = join(import.meta.dirname, 'check-catalogues.snapshot.json');
const snapshot = JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8')) as Record<string, string[]>;

describe('catalogues behind CHECK constraints', () => {
  const checks = catalogueChecks();
  const exported = [...checks.keys()].filter((name) => catalogueValues(name) !== undefined);

  it('finds the migration-built CHECKs', () => {
    expect(exported.length).toBeGreaterThan(40);
  });

  it('snapshots exactly the catalogues migrations interpolate', () => {
    expect(Object.keys(snapshot).toSorted()).toEqual(exported.toSorted());
  });

  it.each(exported.toSorted())('%s has not changed without a migration', (name) => {
    const constraints = [...(checks.get(name) ?? [])].join(', ');
    expect(
      [...(catalogueValues(name) ?? [])],
      `${name} feeds ${constraints}. A database created before this change keeps the old list: ` +
        'add a migration that drops and re-adds the constraint from the catalogue, then update ' +
        'test/quality/check-catalogues.snapshot.json.',
    ).toEqual(snapshot[name]);
  });
});
