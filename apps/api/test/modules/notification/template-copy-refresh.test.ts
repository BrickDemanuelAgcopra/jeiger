/**
 * The two seeders that give an existing template row copy it did not have
 * (P46 `fillTemplatePlaceholders`, P61 `refreshSeededTemplateCopy`): which
 * rows each sends and that neither asks anything when there is nothing to
 * send. The `WHERE` that protects an administrator's edit is proved against
 * PostgreSQL in the integration suite.
 */

import { describe, expect, it } from 'vitest';

import {
  fillTemplatePlaceholders,
  refreshSeededTemplateCopy,
  templateDefaultRows,
} from '../../../src/modules/notification/seed/notification-template-defaults.js';
import {
  EMAIL_COLORS,
  EMAIL_ICON_URL,
  emailFrame,
} from '../../../src/modules/notification/seed/email-frame.js';
import { emailFrameTemplateKeys } from '../../../src/migrations/1789012880000-EmailFrameRedesign.js';

function recorder() {
  const calls: { sql: string; params: readonly unknown[] }[] = [];
  return {
    calls,
    executor: {
      query: async (sql: string, params: readonly unknown[] = []) => {
        calls.push({ sql, params });
        return [];
      },
    },
  };
}

const withCopy = templateDefaultRows().filter((row) => row.enabled);
const aKey = withCopy[0]?.key ?? '';

describe('fillTemplatePlaceholders', () => {
  it('sends every row that has copy when no key is named', async () => {
    const { calls, executor } = recorder();
    await fillTemplatePlaceholders(executor);
    expect(calls).toHaveLength(1);
    const [keys, channels, locales, subjects, bodies, links] = (calls[0]?.params ??
      []) as string[][];
    expect(keys).toHaveLength(withCopy.length);
    expect(channels).toHaveLength(withCopy.length);
    expect(locales?.every((locale) => locale === 'en')).toBe(true);
    expect(subjects).toHaveLength(withCopy.length);
    expect(bodies?.every((body) => body.length > 0)).toBe(true);
    expect(links).toHaveLength(withCopy.length);
    // Only a still-empty, disabled, never-saved row is filled.
    expect(calls[0]?.sql).toContain(`t.body = '' AND t.enabled = false`);
  });

  it('narrows to the named keys, and asks nothing for keys with no copy', async () => {
    const { calls, executor } = recorder();
    await fillTemplatePlaceholders(executor, [aKey]);
    const keys = ((calls[0]?.params ?? []) as string[][])[0];
    expect(new Set(keys)).toEqual(new Set([aKey]));
    await fillTemplatePlaceholders(executor, ['no.such.template']);
    expect(calls).toHaveLength(1);
  });
});

describe('refreshSeededTemplateCopy', () => {
  it('replaces the copy of the named, never-saved rows', async () => {
    const { calls, executor } = recorder();
    await refreshSeededTemplateCopy(executor, [aKey]);
    expect(calls).toHaveLength(1);
    const params = calls[0]?.params as string[][];
    expect(new Set(params[0])).toEqual(new Set([aKey]));
    expect(params).toHaveLength(6);
    expect(calls[0]?.sql).toContain('t.version = 0 AND t.updated_by IS NULL');
    expect(calls[0]?.sql).not.toContain(`t.body = ''`);
  });

  it('asks nothing when no named key has copy', async () => {
    const { calls, executor } = recorder();
    await refreshSeededTemplateCopy(executor, []);
    await refreshSeededTemplateCopy(executor, ['no.such.template']);
    expect(calls).toHaveLength(0);
  });
});

describe('refreshSeededTemplateCopy with channels (the 2026-11-09 email frame)', () => {
  it('sends only the named channels of the named keys', async () => {
    const keys = emailFrameTemplateKeys();
    const { calls, executor } = recorder();
    await refreshSeededTemplateCopy(executor, keys, ['email']);
    expect(calls).toHaveLength(1);
    const [sentKeys, channels] = (calls[0]?.params ?? []) as string[][];
    expect(new Set(channels)).toEqual(new Set(['email']));
    expect(sentKeys).toHaveLength(keys.length);
    expect(calls[0]?.sql).toContain('t.version = 0 AND t.updated_by IS NULL');
  });

  it('names every template that ships email copy, and only those', () => {
    const emailRows = withCopy.filter((row) => row.channel === 'email');
    expect(new Set(emailFrameTemplateKeys())).toEqual(new Set(emailRows.map((row) => row.key)));
    expect(emailRows.length).toBeGreaterThan(0);
  });
});

describe('the email frame', () => {
  const emailRows = withCopy.filter((row) => row.channel === 'email');

  it('draws every seeded email in it: the icon, the dark page, no old orange', () => {
    for (const row of emailRows) {
      expect(row.body, row.key).toContain(EMAIL_ICON_URL);
      expect(row.body, row.key).toContain(`background-color="${EMAIL_COLORS.page}"`);
      expect(row.body, row.key).not.toContain('#ff5a1f');
      expect(row.body, row.key).not.toContain('#ffffff');
    }
  });

  it('keeps the footer sentence it is given, and defaults to the account one', () => {
    expect(emailFrame('<mj-text>x</mj-text>', 'Because {{why}}.')).toContain('Because {{why}}.');
    expect(emailFrame('<mj-text>x</mj-text>')).toContain('you have a {{siteName}} account');
  });
});
