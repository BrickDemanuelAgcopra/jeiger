'use client';

/**
 * The search field and its suggestions (`SRCH-1`, `SRCH-2`, feature map §5).
 *
 * ## Three suggestion sources, and all three exist today
 *
 * Feature map §5 lists "search suggestions, trending searches" with the
 * algorithms under Super Admin, and separately "natural-language, voice & AI
 * semantic search" — which is `SRCH-2` and P83's. There is no suggestions
 * endpoint, and inventing one would be inventing a requirement. So the panel is
 * built from what the platform can honestly answer now:
 *
 * 1. **Recent searches**, from this browser. Not a credential, so `localStorage`
 *    is the right place — CLAUDE.md forbids tokens and PII there, which a query
 *    somebody typed on this device is not. Cleared with one control.
 * 2. **Trending topics**, `GET /taxonomy/topics/trending` — already computed
 *    over an administrator-configured window, already `@Public()`.
 * 3. **Categories**, matched against what has been typed, from the taxonomy the
 *    page already loaded.
 *
 * When P83 adds a suggestions endpoint, it replaces the first two and the
 * markup below does not change.
 *
 * ## A combobox, spelled out
 *
 * `role="combobox"` with `aria-expanded`, `aria-controls` and
 * `aria-activedescendant`, and arrow keys that move a *virtual* cursor without
 * moving DOM focus — so the typed text stays editable while the list is being
 * browsed (WAI-ARIA APG's combobox pattern). A `<datalist>` would be less code
 * and is not navigable in several screen readers; a list of `<button>`s would
 * take the focus out of the field on the first arrow press.
 */

/* oxlint-disable jsx-a11y/no-noninteractive-element-to-interactive-role, jsx-a11y/prefer-tag-over-role --
   this is the WAI-ARIA APG combobox pattern, and HTML has no element for it.

   `prefer-tag-over-role` suggests `datalist` or `select` for `listbox`. Neither
   fits: a `<select>` is a choice from a closed set rather than a text field with
   suggestions, and a `<datalist>` is not navigable in several screen readers and
   cannot carry the per-option decoration this list needs. The APG's own
   combobox pattern is `role="combobox"` on the input with `role="listbox"` and
   `role="option"` on a list the input's `aria-controls` points at, which is what
   this renders — including `aria-activedescendant`, so the typed text stays
   editable while the list is being browsed.

   `no-noninteractive-element-to-interactive-role` objects to `role="option"` on
   an `<li>`. The alternative is a `<div>`, which loses the list semantics for
   any assistive technology that ignores the role — strictly worse. */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Icon, cn } from '@jeiger/ui';

export interface SearchSuggestion {
  readonly kind: 'recent' | 'trending' | 'category';
  readonly label: string;
  /** Where choosing it goes. A category narrows by id; the rest search by text. */
  readonly href: string;
}

export interface SearchFieldProps {
  readonly initialQuery: string;
  readonly trending: readonly { readonly id: string; readonly name: string }[];
  readonly categories: readonly { readonly id: string; readonly label: string }[];
}

/** Where this browser's recent searches live. Namespaced, so it cannot collide. */
const RECENT_KEY = 'jeiger:recent-searches';
const RECENT_MAX = 6;

export function SearchField({
  initialQuery,
  trending,
  categories,
}: SearchFieldProps): React.JSX.Element {
  const t = useTranslations('search.field');
  const router = useRouter();

  const inputId = useId();
  const listId = useId();

  const [text, setText] = useState(initialQuery);
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(-1);
  const [recent, setRecent] = useState<readonly string[]>([]);

  const container = useRef<HTMLDivElement>(null);

  /*
   * The address bar is the truth: a back navigation to a different search must
   * put that text in the field rather than leaving the last thing typed.
   *
   * Adjusted during render rather than in an effect — React's documented way to
   * reset state when a prop changes. An effect would paint the previous search
   * once before correcting it.
   */
  const [lastQuery, setLastQuery] = useState(initialQuery);
  if (lastQuery !== initialQuery) {
    setLastQuery(initialQuery);
    setText(initialQuery);
  }

  useEffect(() => {
    function onPointerDown(event: PointerEvent): void {
      if (!(event.target instanceof Node)) return;
      if (container.current?.contains(event.target) === false) setOpen(false);
    }

    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, []);

  const suggestions = useMemo((): readonly SearchSuggestion[] => {
    const typed = text.trim().toLocaleLowerCase();

    const matched = (values: readonly string[]): readonly string[] =>
      typed.length === 0
        ? values
        : values.filter((value) => value.toLocaleLowerCase().includes(typed));

    return [
      ...matched(recent)
        .slice(0, RECENT_MAX)
        .map((label): SearchSuggestion => ({
          kind: 'recent',
          label,
          href: `/search?q=${encodeURIComponent(label)}`,
        })),
      ...categories
        .filter((category) =>
          typed.length === 0 ? false : category.label.toLocaleLowerCase().includes(typed),
        )
        .slice(0, 5)
        .map((category): SearchSuggestion => ({
          kind: 'category',
          label: category.label,
          href: `/search?categoryIds=${encodeURIComponent(category.id)}`,
        })),
      ...(typed.length === 0
        ? trending.slice(0, 5).map((topic): SearchSuggestion => ({
            kind: 'trending',
            label: topic.name,
            href: `/search?q=${encodeURIComponent(topic.name)}`,
          }))
        : []),
    ];
  }, [categories, recent, text, trending]);

  const choose = useCallback(
    (suggestion: SearchSuggestion) => {
      setOpen(false);
      if (suggestion.kind !== 'category') rememberSearch(suggestion.label, setRecent);
      router.push(suggestion.href);
    },
    [router],
  );

  const submit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setOpen(false);

      const trimmed = text.trim();
      if (trimmed.length > 0) rememberSearch(trimmed, setRecent);

      // `push`, not `replace`: a new search is a place somebody came from and
      // should be able to go back to. Only a *filter* toggle replaces.
      router.push(trimmed.length === 0 ? '/search' : `/search?q=${encodeURIComponent(trimmed)}`);
    },
    [router, text],
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (!open || suggestions.length === 0) {
        if (event.key === 'ArrowDown') setOpen(true);
        return;
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setCursor((index) => (index + 1) % suggestions.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setCursor((index) => (index <= 0 ? suggestions.length - 1 : index - 1));
      } else if (event.key === 'Enter' && cursor >= 0) {
        // Only when a suggestion is highlighted: otherwise Enter submits the
        // typed text, which is what somebody who ignored the list expects.
        const chosen = suggestions[cursor];
        if (chosen !== undefined) {
          event.preventDefault();
          choose(chosen);
        }
      } else if (event.key === 'Escape') {
        setOpen(false);
        setCursor(-1);
      }
    },
    [choose, cursor, open, suggestions],
  );

  const activeId = cursor >= 0 && cursor < suggestions.length ? `${listId}-${cursor}` : undefined;

  return (
    <div ref={container} className="relative">
      {/*
        `<search>` rather than `role="search"`: the element carries the landmark
        implicitly, and the a11y rule set requires it be left implicit —
        `prefer-tag-over-role` rejects the role on a `<div>` and
        `no-redundant-roles` rejects it on `<search>`. jsdom does not implement
        the element and prints one React warning about an unrecognised tag,
        which is a limitation of the test environment rather than the markup;
        `packages/ui`'s `SearchBar` records the same thing.
      */}
      <search className="contents">
        <form onSubmit={submit} className="flex gap-2">
          <div className="relative flex-1">
            <label htmlFor={inputId} className="sr-only">
              {t('label')}
            </label>
            <Icon
              name="search"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-foreground-muted"
            />
            <input
              id={inputId}
              type="search"
              name="q"
              value={text}
              autoComplete="off"
              role="combobox"
              aria-expanded={open && suggestions.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              {...(activeId === undefined ? {} : { 'aria-activedescendant': activeId })}
              placeholder={t('placeholder')}
              onChange={(event) => {
                setText(event.currentTarget.value);
                setOpen(true);
                setCursor(-1);
              }}
              onFocus={() => {
                /*
                 * Recent searches are read here rather than on mount.
                 *
                 * `localStorage` does not exist on the server, so reading it
                 * during render would be a hydration mismatch and reading it in a
                 * mount effect would be a cascading render on every page. Focus is
                 * the event that actually needs the value, and it is also the
                 * moment the list can have changed — another tab may have
                 * searched since this page loaded.
                 */
                setRecent(readRecent());
                setOpen(true);
              }}
              onKeyDown={onKeyDown}
              className={cn(
                'w-full rounded-full border border-border bg-surface py-2.5 pr-4 pl-9 text-sm',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              )}
            />
          </div>
          <button
            type="submit"
            className={cn(
              'rounded-full bg-brand px-4 text-sm text-brand-foreground',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            )}
          >
            {t('submit')}
          </button>
        </form>
      </search>

      {/*
        Always in the DOM, hidden with `hidden` rather than unmounted: a listbox
        that `aria-controls` points at has to exist for the reference to be
        valid, and an empty one is announced as such.
      */}
      <ul
        id={listId}
        role="listbox"
        aria-label={t('suggestions')}
        hidden={!open || suggestions.length === 0}
        className="absolute z-30 mt-1 w-full rounded-lg border border-border bg-surface p-1 shadow-float"
      >
        {suggestions.map((suggestion, index) => (
          <li
            key={`${suggestion.kind}:${suggestion.label}`}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === cursor}
            // `onPointerDown` rather than `onClick`: the input's blur would
            // close the list before a click landed.
            onPointerDown={(event) => {
              event.preventDefault();
              choose(suggestion);
            }}
            onPointerEnter={() => setCursor(index)}
            className={cn(
              'flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm',
              index === cursor && 'bg-surface-muted',
            )}
          >
            <Icon
              name={
                suggestion.kind === 'recent'
                  ? 'clock'
                  : suggestion.kind === 'trending'
                    ? 'sparkles'
                    : 'layout-grid'
              }
              className="size-4 text-foreground-muted"
            />
            <span className="truncate">{suggestion.label}</span>
            <span className="sr-only">{t(`kind.${suggestion.kind}`)}</span>
          </li>
        ))}
      </ul>

      {recent.length === 0 ? null : (
        <button
          type="button"
          onClick={() => {
            clearRecent();
            setRecent([]);
          }}
          className="mt-1 text-xs text-foreground-muted underline underline-offset-2"
        >
          {t('clearRecent')}
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------ this browser's history */

/**
 * Recent searches, read defensively.
 *
 * Every accessor is wrapped: a private window, cleared site data, or a browser
 * set to block storage makes `localStorage` *throw* rather than return nothing,
 * and a search field that crashed on focus in a private window would be a
 * genuinely bad failure for the sake of a convenience.
 */
function readRecent(): readonly string[] {
  try {
    const raw = globalThis.localStorage?.getItem(RECENT_KEY);
    if (raw === null || raw === undefined) return [];

    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string').slice(0, RECENT_MAX)
      : [];
  } catch {
    return [];
  }
}

function rememberSearch(query: string, onChange: (next: readonly string[]) => void): void {
  const next = [query, ...readRecent().filter((entry) => entry !== query)].slice(0, RECENT_MAX);
  onChange(next);

  try {
    globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // The in-memory list still works for this page view, which is the whole
    // benefit in a session where storage is unavailable anyway.
  }
}

function clearRecent(): void {
  try {
    globalThis.localStorage?.removeItem(RECENT_KEY);
  } catch {
    // Nothing to clear if it could not be written in the first place.
  }
}
