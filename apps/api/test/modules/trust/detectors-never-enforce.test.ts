/**
 * A detection never decides (`TS-3`, P85b · TASK-085b; ADR-100 §3).
 *
 * `PRD TS-3` gives automated detection "tunable thresholds" and nothing else;
 * `TS-2`'s thirteen enforcement actions belong to a moderator working a case,
 * and `modules/trust`'s own README says so in the strongest terms it has
 * available: "A module that wants to *enforce* something does not: enforcement
 * is a moderator's decision on a case, and there is no service call for it."
 *
 * Half of that claim is a type — `TrustDetectionOutcome` has nowhere to put an
 * action, which `packages/contracts/test/trust-detectors.test.ts` asserts. The
 * other half is the absence of a code path, and an absence is exactly the kind
 * of property a future prompt removes by accident while adding a feature. So it
 * is a **grep**, the shape P58 established for "append-only by the absence of a
 * code path" and P64 for the RPS game log.
 *
 * What it forbids and why each one:
 *
 * - `EnforcementService` / `RestrictionService` — the two classes that can take
 *   an action. A detector that injected either would be enforcement with no
 *   moderator and no `admin_audit` row naming one.
 * - `trust.action` — the domain event seven of the thirteen actions travel on.
 *   Publishing it from here would make a suspension happen with no case
 *   recording who decided it (ADR-032 §4's `DELEGATED_ACTIONS`).
 * - `RESTRICTIONS` — the port `social` and `commerce` ask. A detector writing
 *   through it would restrict somebody outside the console entirely.
 *
 * It deliberately does **not** forbid `TRUST_DETECTIONS`: opening a case is the
 * whole point, and a case is a question rather than an answer.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DETECTIONS = join(import.meta.dirname, '../../../src/modules/trust/detections');

/** Every `.ts` under the detector folder, recursively. */
function sources(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      found.push(...sources(path));
      continue;
    }
    if (entry.endsWith('.ts')) found.push(path);
  }
  return found;
}

/**
 * Identifiers that would mean a detector could act.
 *
 * Matched on a word boundary so a *sentence* about enforcement in a header
 * comment is fine — the point is to catch an import or a call, and prose is
 * what the headers here are mostly made of.
 */
const FORBIDDEN = [
  'EnforcementService',
  'RestrictionService',
  'RESTRICTIONS',
  'RestrictionStore',
  'EnforcementRequest',
];

/** The `trust.action` event, in either of the spellings a publisher uses. */
const FORBIDDEN_EVENTS = [/['"`]trust\.action['"`]/u, /\bTrustEvents\b/u];

describe('the detectors cannot enforce anything', () => {
  const files = sources(DETECTIONS);

  it('found the detector folder at all, so a green sweep means something', () => {
    // The P59 rule: a sweep over an empty list passes for the wrong reason.
    expect(files.length).toBeGreaterThanOrEqual(8);
    expect(files.some((path) => path.endsWith('deception.service.ts'))).toBe(true);
    expect(files.some((path) => path.endsWith('policy-detector.pass.ts'))).toBe(true);
  });

  it.each(files.map((path) => [path.slice(DETECTIONS.length + 1), path]))(
    '%s names nothing that could take an enforcement action',
    (_name, path) => {
      const source = readFileSync(path, 'utf8');
      for (const identifier of FORBIDDEN) {
        expect(
          new RegExp(String.raw`\b${identifier}\b`, 'u').test(source),
          `${identifier} appears here. A detection opens a case; TS-2's actions are a moderator's on it.`,
        ).toBe(false);
      }
      for (const pattern of FORBIDDEN_EVENTS) {
        expect(
          pattern.test(source),
          `${pattern.source} appears here. Publishing an enforcement decision from a detector would make a suspension happen with no case naming who decided it.`,
        ).toBe(false);
      }
    },
  );

  it('does open cases — the thing it is allowed to do', () => {
    const filing = files.filter((path) => readFileSync(path, 'utf8').includes('TRUST_DETECTIONS'));
    // Mutation check: without this, the sweep above would also pass over a
    // folder that had stopped detecting anything at all.
    expect(filing.length).toBeGreaterThanOrEqual(3);
  });
});
