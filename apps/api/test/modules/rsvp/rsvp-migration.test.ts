/**
 * The two things about `RSVP-2`/`RSVP-3` that no other test can see (P86a ·
 * ADR-103).
 *
 * ## 1. The statuses written *literally* into a migration
 *
 * `check-catalogues.test.ts` watches the plain `col IN (${list(X)})` form, which
 * is the only shape its regular expression matches — so a catalogue folded into
 * a compound rule, or into an index predicate, is a catalogue nobody is watching
 * (the P85d finding). The waitlist migration has three of those, and they are
 * written as literals rather than interpolations **on purpose**: an
 * interpolation quietly gives a fresh database one rule and every older one
 * another (the P75 finding), while a literal plus this test forces an explicit
 * migration the next time the catalogue changes.
 *
 * ## 2. `event_check_ins` is append-only by the absence of a code path
 *
 * PostgreSQL cannot be told "insert, and the retention sweep only", so the
 * guarantee is that no other code path exists — the P58 rule, and the shape
 * P66's `dating_swipes` grep test has. Two deletes are allowed **by name**: the
 * retention sweep, which is the feature §14 asks for, and the erasure
 * contributor, which `AUTH-6` requires.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ACTIVE_EVENT_WAITLIST_STATUSES } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

const MIGRATION = join(
  import.meta.dirname,
  '../../../src/migrations/1789007100000-CreateEventWaitlistAndCheckIns.ts',
);
const MODULE = join(import.meta.dirname, '../../../src/modules/rsvp');

function sources(directory: string): { path: string; text: string }[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') ? [{ path, text: readFileSync(path, 'utf8') }] : [];
  });
}

describe('the literal statuses in the waitlist migration', () => {
  // From the class down: the file's own header explains the rule in prose and
  // quotes the shape, which is not a constraint anybody's database has.
  const source = readFileSync(MIGRATION, 'utf8');
  const migration = source.slice(source.indexOf('export class'));
  const literal = `(${ACTIVE_EVENT_WAITLIST_STATUSES.map((status) => `'${status}'`).join(', ')})`;

  it('writes ACTIVE_EVENT_WAITLIST_STATUSES into every rule that needs it', () => {
    // Two partial indexes and one CHECK. If the catalogue grows a status, this
    // count is what says "add a migration that drops and re-adds all three".
    const occurrences = migration.split(`IN ${literal}`).length - 1;
    expect(
      occurrences,
      `the migration must write ${literal} in every rule the active statuses decide: ` +
        'the live-entry unique index, the line index and the resolved-at CHECK',
    ).toBe(3);
  });

  it('interpolates a catalogue only in the shape the sweep watches', () => {
    // `check-catalogues.test.ts` matches exactly
    // `CONSTRAINT <name> CHECK (<col> IN (${list(X)}))`. An interpolation
    // anywhere else — a compound CHECK, an index predicate — is a catalogue
    // nobody is watching, which is the P85d finding.
    const interpolations = [...migration.matchAll(/\$\{list\(\w+\)\}/gu)];
    expect(interpolations.length).toBeGreaterThan(0);
    for (const match of interpolations) {
      const before = migration.slice(Math.max(0, (match.index ?? 0) - 120), match.index);
      expect(
        before,
        'this interpolation is not in the plain `CONSTRAINT … CHECK (col IN (…))` form the ' +
          'catalogue sweep matches, so the catalogue behind it is unwatched',
      ).toMatch(/CONSTRAINT\s+\w+\s+CHECK \(\s*\w+ IN \($/u);
    }
  });
});

describe('event_check_ins is append-only', () => {
  const files = sources(MODULE);

  it('has exactly two deletes over it, and both are named', () => {
    const deleting = files.filter(({ text }) =>
      /CheckInRow\)\s*\.delete\(|event_check_ins/u.test(text),
    );
    const offenders = deleting.filter(
      ({ path, text }) =>
        /getRepository\(CheckInRow\)\s*\.delete\(/u.test(text) &&
        !path.endsWith('rsvp.store.ts') &&
        !path.endsWith('rsvp-registrations.ts'),
    );
    expect(offenders.map(({ path }) => path)).toEqual([]);

    const store = files.find(({ path }) => path.endsWith('rsvp.store.ts'))?.text ?? '';
    // One TypeORM delete (the erasure contributor's) and one SQL delete (the
    // retention sweep's). A third of either is the thing this test exists for.
    expect(store.match(/getRepository\(CheckInRow\)\s*\.delete\(/gu) ?? []).toHaveLength(1);
    expect(store.match(/DELETE FROM event_check_ins/gu) ?? []).toHaveLength(1);
  });

  it('never truncates one, and edits one only to forget who recorded it', () => {
    for (const { path, text } of files) {
      expect(text, path).not.toMatch(/TRUNCATE\s+event_check_ins/iu);
      expect(text, path).not.toMatch(/UPDATE\s+event_check_ins/iu);
      if (path.endsWith('rsvp.store.ts')) continue;
      expect(text, path).not.toMatch(/getRepository\(CheckInRow\)\s*\.update\(/u);
    }

    // The one edit, and what it may touch: `AUTH-6` requires the module to
    // forget an erased account as the person who recorded somebody's check-in.
    // What was recorded — the action, the method, the instant — is never edited.
    const store = files.find(({ path }) => path.endsWith('rsvp.store.ts'))?.text ?? '';
    const edits = store.match(/getRepository\(CheckInRow\)\s*\.update\([^;]*\)/gu) ?? [];
    expect(edits).toHaveLength(1);
    expect(edits[0]).toContain('recordedBy');
    for (const column of ['action', 'method', 'recordedAt', 'guests']) {
      expect(edits[0], column).not.toContain(column);
    }
  });
});
