'use client';

/**
 * The search field and its suggestions (`SRCH-1`, `SRCH-2`, feature map §5).
 *
 * ## Two suggestion sources: this browser, and the platform (P83d)
 *
 * 1. **Recent searches**, from this browser. Not a credential, so
 *    `localStorage` is the right place — CLAUDE.md forbids tokens and PII
 *    there, which a query somebody typed on this device is not. Cleared with
 *    one control, and deliberately still not synced to the account: doing that
 *    would make it a browsing history subject to `AUTH-6` (PRD §12 q127, still
 *    open).
 * 2. **`GET /search/suggest`**, asked as somebody types. It answers popular
 *    phrases, matching categories and entity names, which is what P83b
 *    replaced this component's own category matching and taxonomy trending
 *    with — the prediction the previous header made, and the markup did not
 *    change.
 *
 * `GET /search/trending` fills the panel before anything is typed. A phrase
 * reaches either list only above `search.suggestions.minSearches` **and** only
 * if the PII scrubber leaves it unchanged — two rules, because no count fixes
 * a phone number two hundred people searched for (q569). Nothing is filtered
 * again here: a second opinion in this component would be a second, weaker
 * privacy rule.
 *
 * ## The served list is debounced and single-flight
 *
 * One request in the air at a time, the previous one aborted. A suggestion
 * panel that raced would show the answer to a prefix the reader has already
 * typed past, which reads as the list jumping around under the cursor.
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
import { SearchSuggestionsSchema } from '@jeiger/contracts';

import { VoiceSearch } from '@/components/search/voice-search';

export interface SearchSuggestion {
  readonly kind: 'recent' | 'trending' | 'category' | 'query' | 'entity';
  readonly label: string;
  /** Where choosing it goes. A category narrows by id; the rest search by text. */
  readonly href: string;
}

export interface SearchFieldProps {
  readonly initialQuery: string;
  /** `GET /search/trending`'s phrases, for a panel with nothing typed into it. */
  readonly trending: readonly string[];
  /**
   * Whether the reader may use voice search.
   *
   * `POST /search/voice` is the one search route that needs a session, for a
   * reason that is money rather than privacy (PRD §12 q570). The control is
   * hidden rather than disabled: typing works signed out, and a disabled
   * microphone with no explanation is worse than no microphone.
   */
  readonly signedIn: boolean;
  /** Whether this search asked the model to read the phrase (`?nl=true`). */
  readonly naturalLanguage: boolean;
}

/** Where this browser's recent searches live. Namespaced, so it cannot collide. */
const RECENT_KEY = 'jeiger:recent-searches';
const RECENT_MAX = 6;

/** Long enough that a typist is not asking on every keystroke, short enough to feel live. */
const SUGGEST_DEBOUNCE_MS = 180;

/** `search.suggestions.minPrefixLength` defaults to 3; asking below it answers nothing. */
const SUGGEST_MIN_PREFIX = 2;

export function SearchField({
  initialQuery,
  trending,
  signedIn,
  naturalLanguage,
}: SearchFieldProps): React.JSX.Element {
  const t = useTranslations('search.field');
  const router = useRouter();

  const inputId = useId();
  const listId = useId();

  const [text, setText] = useState(initialQuery);
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(-1);
  const [recent, setRecent] = useState<readonly string[]>([]);
  const [served, setServed] = useState<readonly SearchSuggestion[]>([]);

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

  /*
   * The served list, debounced and single-flight.
   *
   * The abort is what makes it single-flight: without it the answer to `ca`
   * can land after the answer to `cafe` and replace it, which reads as the
   * list jumping around under the cursor. A failed or aborted request leaves
   * the list as it was rather than blanking it — a suggestion panel that
   * flickers empty on every slow request is worse than a slightly stale one.
   */
  useEffect(() => {
    const typed = text.trim();
    // Not cleared here: `setServed([])` would be a synchronous setState inside
    // an effect (`react(set-state-in-effect)`). The list is filtered out during
    // render instead, below, which is the same result one render earlier.
    if (typed.length < SUGGEST_MIN_PREFIX) return;

    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch(`/api/search/suggest?q=${encodeURIComponent(typed)}`, {
            signal: controller.signal,
          });
          if (!response.ok) return;
          const parsed = SearchSuggestionsSchema.safeParse(await response.json());
          if (!parsed.success) return;
          setServed(parsed.data.suggestions.map(toSuggestion));
        } catch {
          // Aborted, offline, or a shape this app does not know. The panel
          // keeps whatever it had; nothing here is worth an error.
        }
      })();
    }, SUGGEST_DEBOUNCE_MS);

    return () => {
      globalThis.clearTimeout(timer);
      controller.abort();
    };
  }, [text]);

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

    /*
     * This browser's own history first, then the platform's.
     *
     * A reader looking for something they searched last week wants it at the
     * top, and it is the one part of this list nobody else can see. The served
     * half is de-duplicated against it so a phrase does not appear twice with
     * two different icons.
     */
    const mine = matched(recent)
      .slice(0, RECENT_MAX)
      .map((label): SearchSuggestion => ({
        kind: 'recent',
        label,
        href: `/search?q=${encodeURIComponent(label)}`,
      }));

    const seen = new Set(mine.map((entry) => entry.label.toLocaleLowerCase()));

    // Below the prefix length nothing served is shown, whatever the last
    // answer held — deleting back to two letters must not leave the answer to
    // five on screen.
    const fromServer = typed.length < SUGGEST_MIN_PREFIX ? [] : served;

    return [
      ...mine,
      ...fromServer.filter((entry) => !seen.has(entry.label.toLocaleLowerCase())),
      ...(typed.length === 0
        ? trending.slice(0, 5).map((phrase): SearchSuggestion => ({
            kind: 'trending',
            label: phrase,
            href: `/search?q=${encodeURIComponent(phrase)}`,
          }))
        : []),
    ];
  }, [recent, served, text, trending]);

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

      if (trimmed.length === 0) {
        router.push('/search');
        return;
      }

      /*
       * The natural-language switch rides along.
       *
       * It is a property of *how* this reader wants to search rather than of
       * one phrase, so turning it on and typing a second question keeps it on.
       * `push`, not `replace`: a new search is a place somebody came from and
       * should be able to go back to. Only a *filter* toggle replaces.
       */
      const params = new URLSearchParams({ q: trimmed });
      if (naturalLanguage) params.set('nl', 'true');
      router.push(`/search?${params.toString()}`);
    },
    [naturalLanguage, router, text],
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
          {signedIn ? <VoiceSearch /> : null}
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
        The natural-language switch is a **link**, not a checkbox.
        It changes the URL, and the URL is the search — a control that held it
        in component state would be one more thing the address bar does not
        say, which is the whole argument `/search` is built on. Rendered under
        the field rather than inside it, so the form's tab order is field →
        voice → submit.
      */}
      <p className="mt-1 text-xs text-foreground-muted">
        <a
          href={naturalLanguageHref(text, naturalLanguage)}
          // No `aria-pressed`: it is not supported on a link, and it would be
          // the wrong promise anyway — this navigates rather than toggling in
          // place. The label says which state it is in and which it goes to.
          data-testid="nl-toggle"
          className={cn('underline underline-offset-2', naturalLanguage && 'font-medium')}
        >
          {t(naturalLanguage ? 'nlOn' : 'nlOff')}
        </a>
      </p>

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
            <Icon name={ICONS[suggestion.kind]} className="size-4 text-foreground-muted" />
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

/** One icon per suggestion kind. A closed map, so a new kind is a type error. */
const ICONS = {
  recent: 'clock',
  trending: 'sparkles',
  category: 'layout-grid',
  query: 'search',
  entity: 'store',
} as const satisfies Record<SearchSuggestion['kind'], string>;

/**
 * One served suggestion → somewhere to go.
 *
 * A `category` narrows by id, which is the one kind that can do better than a
 * text search. A `query` and an `entity` both search for the text: an entity
 * suggestion carries an id and a type but no slug, and guessing a listing URL
 * from a name would be a link that 404s — a search for the name always finds
 * it.
 */
function toSuggestion(suggestion: {
  text: string;
  kind: 'query' | 'category' | 'entity';
  id: string | null;
}): SearchSuggestion {
  if (suggestion.kind === 'category' && suggestion.id !== null) {
    return {
      kind: 'category',
      label: suggestion.text,
      href: `/search?categoryIds=${encodeURIComponent(suggestion.id)}`,
    };
  }
  return {
    kind: suggestion.kind === 'category' ? 'category' : suggestion.kind,
    label: suggestion.text,
    href: `/search?q=${encodeURIComponent(suggestion.text)}`,
  };
}

/** The same search with the natural-language switch flipped. */
function naturalLanguageHref(text: string, on: boolean): string {
  const params = new URLSearchParams();
  const trimmed = text.trim();
  if (trimmed.length > 0) params.set('q', trimmed);
  if (!on) params.set('nl', 'true');
  return params.size === 0 ? '/search' : `/search?${params.toString()}`;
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
