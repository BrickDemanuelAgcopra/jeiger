/**
 * The CMS editor's pure edits (P90c · `CMS-1`): adding and removing a
 * language across a whole body, moving a row, and the two conversions a form
 * needs (a UTC wall clock, a blank that means `null`).
 *
 * Kept apart from the components so a test can hold them to the contracts
 * schemas — a language added here must leave a body that still parses once
 * its text is written, and one removed must leave nothing behind anywhere a
 * publish would look (`cmsMissingLocale`'s places).
 */

import type { CmsDocumentType } from '@jeiger/contracts';

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A new language's entry, shaped for the type's `locales` record. Text starts empty. */
export function emptyLocaleEntry(type: CmsDocumentType): unknown {
  const seo = { title: null, description: null };
  switch (type) {
    case 'page': {
      return { title: '', summary: null, blocks: [], seo };
    }
    case 'legal': {
      return { title: '', blocks: [], seo, changeSummary: null };
    }
    case 'home_section': {
      return { title: '', subtitle: null };
    }
    case 'announcement': {
      return { title: '', body: '', ctaLabel: null };
    }
    case 'seo': {
      return { title: '', description: null };
    }
    case 'nav_menu': {
      return '';
    }
  }
}

function mapLocaleRecords(
  type: CmsDocumentType,
  body: unknown,
  change: (record: Json, entry: unknown) => Json,
): unknown {
  if (!isRecord(body)) return body;
  if (type === 'nav_menu') {
    const items = Array.isArray(body['items']) ? body['items'] : [];
    return {
      ...body,
      items: items.map((item: unknown) =>
        isRecord(item) && isRecord(item['labels'])
          ? Object.assign({}, item, { labels: change(item['labels'], '') })
          : item,
      ),
    };
  }
  const next: Json = {
    ...body,
    ...(isRecord(body['locales'])
      ? { locales: change(body['locales'], emptyLocaleEntry(type)) }
      : {}),
  };
  if (type === 'home_section' && Array.isArray(body['items'])) {
    next['items'] = body['items'].map((item: unknown) =>
      isRecord(item) && isRecord(item['locales'])
        ? { ...item, locales: change(item['locales'], { title: '', subtitle: null }) }
        : item,
    );
  }
  return next;
}

/**
 * Add a language everywhere a body is localised — the document's own
 * `locales`, every band item's, every menu item's labels — so a publish that
 * requires it finds it. Entries that exist are kept.
 */
export function withLocaleAdded(type: CmsDocumentType, body: unknown, locale: string): unknown {
  return mapLocaleRecords(type, body, (record, entry) =>
    Object.hasOwn(record, locale) ? record : { ...record, [locale]: structuredClone(entry) },
  );
}

/** Remove a language everywhere. The caller refuses the platform's default. */
export function withLocaleRemoved(type: CmsDocumentType, body: unknown, locale: string): unknown {
  return mapLocaleRecords(type, body, (record) =>
    Object.fromEntries(Object.entries(record).filter(([key]) => key !== locale)),
  );
}

/** One row moved from `from` to `to`, the rest in order. Out of range is a no-op. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as T);
  return next;
}

/**
 * An instant as a `datetime-local` value **in UTC** — the field is labelled
 * UTC, because a window is one instant everywhere and the editor's own zone is
 * not the audience's.
 */
export function isoToUtcInput(iso: string | null): string {
  if (iso === null) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 16);
}

/** The reverse; a blank field is `null` (open-ended). */
export function utcInputToIso(value: string): string | null {
  // The exact `datetime-local` shape: `Date` parses a surprising amount of
  // anything else ("not a date:00Z" is a date in V8).
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(value)) return null;
  const date = new Date(`${value}:00Z`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** A blank optional text is `null`, never `''` — the schemas refuse an empty string. */
export function nullIfBlank(value: string): string | null {
  return value.trim().length === 0 ? null : value;
}

/** A comma- or space-separated list, trimmed, upper-cased, each once. */
export function parseCodeList(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[\s,]+/u)
        .map((entry) => entry.trim().toUpperCase())
        .filter((entry) => entry.length > 0),
    ),
  ];
}

/** Toggle one value in a list, keeping order. */
export function toggled<T>(list: readonly T[], value: T, on: boolean): T[] {
  const without = list.filter((entry) => entry !== value);
  return on ? [...without, value] : without;
}
