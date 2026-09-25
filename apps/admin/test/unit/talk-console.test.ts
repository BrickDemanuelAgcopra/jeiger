/**
 * Content ▸ Talk's typed table and its closed vocabularies, swept against the
 * shipped catalogues and the API's own answer (`SOC-4`, feature map §19, §40 ·
 * P88f).
 *
 * `qa-console.test.ts`'s sweep for the forum: a `forum.*` key renamed in
 * `@jeiger/contracts` would leave this table valid and the panel empty, and an
 * editor name the API starts answering would render as an unlinked word. Both
 * fail here instead.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { CONFIG_KEYS, FLAG_KEYS } from '@jeiger/contracts';

import { NAV_NODES, navNodeAt } from '../../src/lib/nav';
import {
  TALK_CONSOLE,
  TALK_EDITOR_OF,
  TALK_MODERATE,
  TALK_OUTCOMES,
  TALK_OUTCOME_COPY,
  TALK_PATH,
  TALK_RULE_EDITORS,
  talkReturnPath,
  toTalkOutcome,
  withTalkOutcome,
} from '../../src/lib/talk-console';

const API_CONTROLLER = join(
  process.cwd(),
  '..',
  'api',
  'src',
  'modules',
  'social',
  'forum',
  'admin-forum.controller.ts',
);

describe('the Talk console table', () => {
  it('covers every `forum.*` row the catalogue carries, so none is homeless', () => {
    const catalogued = CONFIG_KEYS.map((entry) => entry.key).filter((key) =>
      key.startsWith('forum.'),
    );
    expect([...TALK_CONSOLE.keys].toSorted()).toEqual(catalogued.toSorted());
  });

  it('names the catalogued switch, and prices nothing — §29 sells no forum tier', () => {
    const known = new Set(FLAG_KEYS.map((entry) => entry.key));
    expect(TALK_CONSOLE.flags.filter((key) => !known.has(key))).toEqual([]);
    expect([...TALK_CONSOLE.flags]).toEqual(['talk_forum']);
    expect(TALK_CONSOLE.grants).toEqual([]);
  });

  it('links every editor to a page the nav catalogue knows', () => {
    const paths = new Set(NAV_NODES.map((node) => node.path));
    for (const [name, path] of Object.entries(TALK_RULE_EDITORS)) {
      expect(paths.has(path), `${name} points at ${path}, which is not a nav node`).toBe(true);
    }
  });

  it('maps every editor the API names in `GET /admin/forum/settings`', () => {
    const source = readFileSync(API_CONTROLLER, 'utf8');
    const block = /editors:\s*\{([^}]*)\}/u.exec(source)?.[1] ?? '';
    const named = [...block.matchAll(/'?([\w.*]+)'?\s*:/gu)].map((match) => match[1]);
    expect(named.length).toBeGreaterThan(0);
    expect(named.toSorted()).toEqual(Object.keys(TALK_EDITOR_OF).toSorted());
  });

  it('asks what every `/admin/forum` route asks, which is its nav node’s permission', () => {
    const source = readFileSync(API_CONTROLLER, 'utf8');
    const asked = new Set(
      [...source.matchAll(/@RequiresPermission\('([\w.]+)'\)/gu)].map((match) => match[1]),
    );
    expect([...asked]).toEqual([TALK_MODERATE]);
    const node = navNodeAt(TALK_PATH);
    expect(node?.built).toBe(true);
    expect(node?.permission).toBe(TALK_MODERATE);
  });
});

describe('a decision coming back', () => {
  it('reads an outcome only from its closed list, and has copy for each', () => {
    expect(toTalkOutcome('removed')).toBe('removed');
    expect(toTalkOutcome('<b>hi</b>')).toBeUndefined();
    for (const outcome of TALK_OUTCOMES)
      expect(TALK_OUTCOME_COPY[outcome].length).toBeGreaterThan(0);
  });

  it('returns only to a path under the console', () => {
    expect(talkReturnPath('/content/talk?status=removed')).toBe('/content/talk?status=removed');
    expect(talkReturnPath('/content/talk/6c9f0f35-1a8d-4c4a-9f0b-2f7f0a3b9a11')).toBe(
      '/content/talk/6c9f0f35-1a8d-4c4a-9f0b-2f7f0a3b9a11',
    );
    for (const hostile of [
      'https://evil.example/content/talk',
      '//evil.example',
      '/content/talk//evil.example',
      '/content/talkative',
      '/users',
      '/content/talk/\\evil',
      undefined,
      42,
    ]) {
      expect(talkReturnPath(hostile)).toBe(TALK_PATH);
    }
  });

  it('keeps the filters the moderator was on and sets the outcome once', () => {
    expect(withTalkOutcome('/content/talk?status=published&done=locked', 'removed')).toBe(
      '/content/talk?status=published&done=removed',
    );
    expect(withTalkOutcome('/content/talk', 'unchanged')).toBe('/content/talk?done=unchanged');
  });
});
