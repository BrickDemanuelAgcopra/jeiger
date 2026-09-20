/**
 * Content ▸ Q&A's typed table, swept against the shipped catalogues
 * (`QA-1`, feature map §20, §40 · P83d).
 *
 * `satisfies` already makes a misspelt key a compile error. What it cannot
 * catch is a key that is *renamed or dropped* in `@jeiger/contracts` while this
 * table still names the old one — `ConfigKey` is a union, so removing a member
 * makes this file stop compiling, but a **rename** would leave the table valid
 * and the panel empty. A panel that quietly shows nothing is the failure mode
 * `dating-consoles.test.ts` was written for, and this is the same sweep.
 *
 * The empty `grants` list is asserted rather than assumed, because it is a
 * decision: feature map §29's entitlement matrix sells no Q&A tier, so a
 * feature key invented for it would refuse **every** account at `can()`'s
 * `plan` step rather than gating anything (PRD §12 q557, the q543 trap). If
 * somebody ever adds one, this is what should make them justify it.
 */

import { describe, expect, it } from 'vitest';
import { CONFIG_KEYS, FLAG_KEYS } from '@jeiger/contracts';

import { QA_CONSOLE, QA_RULE_EDITORS } from '@/lib/qa-console';
import { NAV_NODES } from '@/lib/nav';

describe('the Q&A console table', () => {
  it('names a catalogued config key for every rule it explains', () => {
    const known = new Set(CONFIG_KEYS.map((entry) => entry.key));
    expect(QA_CONSOLE.keys.filter((key) => !known.has(key))).toEqual([]);
  });

  it('names a catalogued flag for both switches', () => {
    const known = new Set(FLAG_KEYS.map((entry) => entry.key));
    expect(QA_CONSOLE.flags.filter((key) => !known.has(key))).toEqual([]);
    // The two the API itself names in `GET /admin/qa/settings`.
    expect([...QA_CONSOLE.flags]).toEqual(['business_qa', 'ai_business_qa']);
  });

  it('prices nothing, because §29 sells no Q&A tier', () => {
    expect(QA_CONSOLE.grants).toEqual([]);
  });

  it('covers every `qa.*` row the catalogue carries, so none is homeless', () => {
    const catalogued = CONFIG_KEYS.map((entry) => entry.key).filter((key) => key.startsWith('qa.'));
    expect([...QA_CONSOLE.keys].toSorted()).toEqual(catalogued.toSorted());
  });

  it('links only to pages the nav catalogue knows', () => {
    const paths = new Set(NAV_NODES.map((node) => node.path));
    for (const [name, path] of Object.entries(QA_RULE_EDITORS)) {
      expect(paths.has(path), `${name} points at ${path}, which is not a nav node`).toBe(true);
    }
  });
});
