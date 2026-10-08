/**
 * A brand's theme box, read and written the same way by both consoles that
 * draw one (TASK-107f · `MON-4`; moved here from `apps/admin`'s TASK-107e
 * `themeValueOf` so the operator's dashboard and the tenant manager cannot
 * drift).
 *
 * A theme setting (`BRAND_OPERATOR_SETTINGS`) is typed into one text box and
 * read into the value **its own config catalogue schema** accepts — the same
 * schema `BrandSettingsService` judges the write with — so a refusal lands on
 * the box before any request:
 *
 * - `site.name` — the text, trimmed;
 * - `site.logo_url`, `site.favicon_url` — the address, or `null` when empty;
 * - `site.brand_colors` — `token = #rrggbb` lines (`:` also separates, a
 *   `--jeiger-` prefix and upper-case hex forgiven), blank lines skipped, a
 *   token written twice refused.
 *
 * The problem is returned as data, never as words: each console says it in
 * its own voice and language.
 */

import { configKey } from './config-keys.js';
import type { BrandOperatorSetting } from './brands.js';

export type BrandThemeProblem =
  /** A colour line that is not `token = value`, or whose token is not `[a-z0-9-]+`. */
  | { readonly kind: 'line_shape'; readonly line: number }
  /** A colour line whose value is not `#rrggbb`. */
  | { readonly kind: 'not_a_colour'; readonly line: number; readonly colour: string }
  /** A token given on an earlier line too. */
  | { readonly kind: 'token_twice'; readonly line: number; readonly token: string }
  /** The key's catalogue schema refused the value. */
  | { readonly kind: 'refused' }
  /** The key is not in the config catalogue. */
  | { readonly kind: 'uncatalogued' };

export type BrandThemeRead =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly problem: BrandThemeProblem };

const TOKEN = /^[a-z0-9-]+$/u;
const COLOUR = /^#[0-9a-f]{6}$/u;

function coloursOf(text: string): BrandThemeRead {
  const colours: Record<string, string> = {};
  const rows = text
    .split(/\r?\n/u)
    .map((row, index) => ({ row: row.trim(), line: index + 1 }))
    .filter((entry) => entry.row.length > 0);
  for (const { row, line } of rows) {
    const match = /^([^=:]+)[=:](.*)$/u.exec(row);
    const token = match?.[1]?.trim().replace(/^--jeiger-/u, '') ?? '';
    const colour = match?.[2]?.trim().toLowerCase() ?? '';
    if (match === null || !TOKEN.test(token)) {
      return { ok: false, problem: { kind: 'line_shape', line } };
    }
    if (!COLOUR.test(colour)) {
      return { ok: false, problem: { kind: 'not_a_colour', line, colour } };
    }
    if (Object.hasOwn(colours, token)) {
      return { ok: false, problem: { kind: 'token_twice', line, token } };
    }
    colours[token] = colour;
  }
  return { ok: true, value: colours };
}

/** A theme box's text as the value its key's catalogue schema accepts. */
export function brandThemeValueOf(key: BrandOperatorSetting, text: string): BrandThemeRead {
  const trimmed = text.trim();
  let candidate: unknown = trimmed;
  if (key === 'site.logo_url' || key === 'site.favicon_url') {
    candidate = trimmed.length === 0 ? null : trimmed;
  }
  if (key === 'site.brand_colors') {
    const read = coloursOf(text);
    if (!read.ok) return read;
    candidate = read.value;
  }
  const schema = configKey(key)?.schema;
  if (schema === undefined) return { ok: false, problem: { kind: 'uncatalogued' } };
  if (!schema.safeParse(candidate).success) return { ok: false, problem: { kind: 'refused' } };
  return { ok: true, value: candidate };
}

/** A stored theme value as its box shows it — {@link brandThemeValueOf}'s inverse. */
export function brandThemeTextOf(key: BrandOperatorSetting, value: unknown): string {
  if (value === null || value === undefined) return '';
  if (key === 'site.brand_colors') {
    if (typeof value !== 'object') return '';
    return Object.entries(value as Record<string, unknown>)
      .map(([token, colour]) => `${token} = ${String(colour)}`)
      .join('\n');
  }
  return typeof value === 'string' ? value : JSON.stringify(value);
}
