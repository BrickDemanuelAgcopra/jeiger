/**
 * The AI consoles' typed table, swept against the shipped catalogues
 * (`AI-1`, feature map §33, §40 · P84d · TASK-084d).
 *
 * `satisfies` already makes a misspelt key a compile error. What it cannot
 * catch is a key *renamed* in `@jeiger/contracts` while this table still names
 * the old one: `ConfigKey` is a union, so a removed member breaks the build,
 * but a rename leaves the table valid and the panel empty. A panel that quietly
 * shows nothing is what `dating-consoles.test.ts` was written for, and this is
 * the same sweep across nine more screens.
 *
 * Two assertions here are about a *decision* rather than a spelling, and both
 * would otherwise be undone by a well-meaning edit:
 *
 * - **`assistant` owns no config row.** Everything behind the assistant is a
 *   `qa.*` row and Content ▸ Q&A claimed those at P83d, beside the queue. A
 *   future prompt that "tidies" them onto this page would put one row in two
 *   editors, and the first symptom would be two screens disagreeing about what
 *   the grounded answer does.
 * - **`safety-models` does not own `messaging.review_*`.** P74 put them on
 *   Dating ▸ Matching Rules *naming this node* as somebody else's future work
 *   (PRD §12 q446). The node arrived; the rows stay where the operator who
 *   manages the feature works.
 *
 * {@link ELSEWHERE} is what makes both testable, in both directions.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONFIG_KEYS, FEATURE_KEYS, FLAG_KEYS } from '@jeiger/contracts';

import {
  AI_CONSOLES,
  AI_RULE_EDITORS,
  ELSEWHERE,
  defaultWindow,
  windowFrom,
} from '@/lib/ai-consoles';
import { DATING_CONSOLES } from '@/lib/dating-consoles';
import { QA_CONSOLE } from '@/lib/qa-console';
import { NAV_NODES, NAV_SECTIONS } from '@/lib/nav';

const consoles = Object.entries(AI_CONSOLES);

describe('AI_CONSOLES', () => {
  const configKeys = new Set<string>(CONFIG_KEYS.map((entry) => entry.key));
  const flagKeys = new Set<string>(FLAG_KEYS.map((entry) => entry.key));
  const featureKeys = new Set<string>(FEATURE_KEYS);

  it.each(consoles)('%s names only catalogued keys, flags and grants', (_name, rules) => {
    expect(rules.keys.filter((key) => !configKeys.has(key))).toEqual([]);
    expect(rules.flags.filter((key) => !flagKeys.has(key))).toEqual([]);
    expect(rules.grants.filter((key) => !featureKeys.has(key))).toEqual([]);
  });

  it('gives every config row one home within this section', () => {
    const all = consoles.flatMap(([, rules]) => [...rules.keys]);
    expect(all.length).toBe(new Set(all).size);
  });

  it('covers every `ai.*` row the catalogue carries, so none is homeless', () => {
    const catalogued = CONFIG_KEYS.map((entry) => entry.key).filter((key) => key.startsWith('ai.'));
    const claimed = consoles
      .flatMap(([, rules]) => [...rules.keys])
      .filter((key) => key.startsWith('ai.'));
    expect(claimed.toSorted()).toEqual(catalogued.toSorted());
  });

  it('claims the prompt-key rows of every P84 feature, so each has a status line', () => {
    /*
     * The five prompts that ship named and unregistered (q586, q592, q593).
     * `rps.trash_talk_prompt_key` is the exception and is asserted below: Games
     * ▸ Rules edits the whole `rps.` family through a prefix.
     */
    const claimed = new Set<string>(consoles.flatMap(([, rules]) => [...rules.keys]));
    for (const key of [
      'event.ai_draft_prompt_key',
      'event.ai_plan_prompt_key',
      'gift.suggest_prompt_key',
      'business.ai_digest_prompt_key',
      'services.lead_summary_prompt_key',
      'profile.guidance_prompt_key',
      'profile.photo_insights_prompt_key',
    ]) {
      expect(claimed.has(key), `${key} is explained by no AI screen`).toBe(true);
    }
    expect(claimed.has('rps.trash_talk_prompt_key')).toBe(false);
  });

  it('leaves the assistant with no config row of its own', () => {
    // A decision, not an oversight — see this file's header.
    expect(AI_CONSOLES.assistant.keys).toEqual([]);
  });

  it('does not take back a row another console already owns', () => {
    const elsewhere = new Set(Object.keys(ELSEWHERE));
    const claimed = consoles.flatMap(([, rules]) => [...rules.keys]);
    expect(claimed.filter((key) => elsewhere.has(key))).toEqual([]);
  });

  it('names, for every such row, the console that really does own it', () => {
    const owners: Readonly<Record<string, readonly string[]>> = {
      '/content/q-a': QA_CONSOLE.keys,
      '/dating/matching-rules': [
        ...DATING_CONSOLES['matching-rules'].keys,
        // P74's chat-safety panel renders on Matching Rules (q446).
        ...DATING_CONSOLES['match-chat'].keys,
      ],
    };
    for (const [key, path] of Object.entries(ELSEWHERE)) {
      if (path in PREFIX_OWNERS) continue;
      const owned = owners[path];
      expect(owned, `${path} is not a console this test knows`).toBeDefined();
      expect(owned?.includes(key), `${path} does not claim ${key}`).toBe(true);
    }
  });

  /**
   * A screen whose editor is a **prefix** rather than a key list.
   *
   * P85e's eight `trust.detector_*` / `trust.deception_*` rows are explained on
   * AI ▸ Safety Models and edited at Trust & Safety ▸ Rules, which passes
   * `prefixes={['trust.']}` to `SettingsScreen`. There is no `keys` array to
   * compare against, so the check reads the shipped page and asserts the prefix
   * is really there — which is stronger than a restatement would be, because a
   * page that stopped passing that prefix would silently leave eight rows with
   * no editor anywhere while this table went on claiming one.
   */
  const PREFIX_OWNERS: Readonly<Record<string, string>> = {
    '/trust-safety/rules': 'trust.',
  };

  it.each(Object.entries(PREFIX_OWNERS))(
    '%s really edits the family it is said to own',
    (path, prefix) => {
      const page = readFileSync(
        resolve(import.meta.dirname, '../../src/app/(admin)', `.${path}`, 'page.tsx'),
        'utf8',
      );
      expect(page, `${path} does not pass prefixes={['${prefix}']}`).toContain(
        `prefixes={['${prefix}']}`,
      );

      const claimed = Object.entries(ELSEWHERE)
        .filter(([, owner]) => owner === path)
        .map(([key]) => key);
      expect(claimed.length, `${path} is named by no ELSEWHERE row`).toBeGreaterThan(0);
      expect(claimed.filter((key) => !key.startsWith(prefix))).toEqual([]);
    },
  );

  it('has one entry per built AI nav child, plus the landing', () => {
    const section = NAV_SECTIONS.find((entry) => entry.label === 'AI');
    expect(section?.built).toBe(true);
    const builtSlugs = (section?.children ?? [])
      .filter((child) => child.built)
      .map((child) => child.slug)
      .toSorted();
    const consoleSlugs = Object.keys(AI_CONSOLES)
      .filter((slug) => slug !== 'generation')
      .toSorted();
    expect(consoleSlugs).toEqual(builtSlugs);
  });

  it('links only to pages the nav catalogue knows', () => {
    const paths = new Set(NAV_NODES.map((node) => node.path));
    for (const [name, path] of Object.entries(AI_RULE_EDITORS)) {
      expect(paths.has(path), `${name} points at ${path}, which is not a nav node`).toBe(true);
    }
    for (const [key, path] of Object.entries(ELSEWHERE)) {
      expect(paths.has(path), `${key} points at ${path}, which is not a nav node`).toBe(true);
    }
  });
});

/**
 * The usage window, which is the only arithmetic this section does.
 *
 * `now` is a parameter, so none of this depends on the clock — and the case
 * that matters is the last one: a window whose ends are the wrong way round
 * answers *nothing at all*, and "no rows" on a cost dashboard reads as "no AI
 * calls have ever been made", which is the one thing it must never say by
 * accident.
 */
describe('the usage window', () => {
  const NOW = new Date('2026-03-01T04:30:00.000Z');

  it('defaults to the last thirty UTC days, inclusive of both ends', () => {
    // Across a leap day: 2026 is not a leap year, so February has 28.
    expect(defaultWindow(NOW)).toEqual({ from: '2026-01-31', to: '2026-03-01' });
  });

  it('takes the day off the clock, not the local date', () => {
    // 04:30Z is the previous evening in the Americas. The aggregate's grain is
    // a UTC day, so a window stated in anything else would not line up with it.
    expect(defaultWindow(NOW).to).toBe('2026-03-01');
  });

  it('keeps a well-formed window', () => {
    expect(windowFrom({ from: '2026-02-01', to: '2026-02-28' }, NOW)).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
  });

  it.each([
    ['not a date', 'yesterday'],
    ['an instant rather than a day', '2026-02-01T00:00:00Z'],
    ['a short form', '26-02-01'],
    ['empty', ''],
  ])('narrows %s back to the default rather than sending it to be refused', (_why, value) => {
    expect(windowFrom({ from: value, to: '2026-02-28' }, NOW).from).toBe(defaultWindow(NOW).from);
  });

  it('falls back entirely when the ends are the wrong way round', () => {
    expect(windowFrom({ from: '2026-02-28', to: '2026-02-01' }, NOW)).toEqual(defaultWindow(NOW));
  });

  it('allows a single day', () => {
    expect(windowFrom({ from: '2026-02-14', to: '2026-02-14' }, NOW)).toEqual({
      from: '2026-02-14',
      to: '2026-02-14',
    });
  });
});
