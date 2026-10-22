'use client';

/**
 * `EVT-5`: "Theme = registered products via search box with '+' to add more
 * (admin max)" (P52, feature map §11 "Search & add").
 *
 * The whole Theme is sent on every change (`PATCH themeProductIds`), so the
 * order is the organizer's and a removed product is really gone. "+" stops at
 * `event.max_theme_products` with a note saying why; the API applies the same
 * row on the write.
 *
 * The box searches as it is typed (TASK-135): the owner typed into it on prod
 * and nothing came back, because only the Search button or Enter asked. From
 * {@link MIN_QUERY_LENGTH} characters a search runs {@link TYPING_PAUSE_MS}
 * after the last keystroke; an answer to an older query is dropped, so a slow
 * response never overwrites the one for what is in the box now. Typing back
 * below {@link MIN_QUERY_LENGTH} clears the results and drops any answer
 * still on its way.
 */

import { useActionState, useCallback, useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input, formatMoney } from '@jeiger/ui';
import type { ProductSummary } from '@jeiger/contracts';

import { setEventThemes } from '@/actions/event.actions';
import { EventFields } from '@/components/events/event-fields';
import { FormError } from '@/components/forms/form-parts';

/** Characters before typing searches on its own; Search and Enter take any. */
const MIN_QUERY_LENGTH = 2;
/** How long typing pauses before it searches. */
const TYPING_PAUSE_MS = 300;

export interface ThemeItem {
  readonly id: string;
  readonly name: string;
  readonly priceMinor: number | null;
  readonly currency: string;
  readonly imageUrl?: string | undefined;
}

export interface ThemePickerProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly theme: readonly ThemeItem[];
  readonly max: number;
  readonly locale: string;
  readonly locked: boolean;
}

export function ThemePicker({
  csrf,
  eventId,
  theme,
  max,
  locale,
  locked,
}: ThemePickerProps): React.JSX.Element {
  const t = useTranslations('events.theme');
  const router = useRouter();
  const resultsId = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<readonly ProductSummary[] | undefined>(undefined);
  const [searching, setSearching] = useState(false);
  const [result, formAction, pending] = useActionState(setEventThemes, undefined);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  const ids = theme.map((item) => item.id);
  const full = ids.length >= max;

  /** The query the newest search was for: an older answer is dropped. */
  const latest = useRef('');

  // Stable, so the typing effect below re-runs on the query alone.
  const search = useCallback(async (text: string): Promise<void> => {
    const q = text.trim();
    if (q.length === 0) return;
    latest.current = q;
    setSearching(true);
    try {
      const params = new URLSearchParams({ q, limit: '10' });
      const response = await fetch(`/api/products/search?${params.toString()}`);
      const items = response.ok
        ? ((await response.json()) as { items: ProductSummary[] }).items
        : [];
      if (latest.current === q) setResults(items);
    } catch {
      if (latest.current === q) setResults([]);
    } finally {
      if (latest.current === q) setSearching(false);
    }
  }, []);

  const type = (text: string): void => {
    setQuery(text);
    if (text.trim().length >= MIN_QUERY_LENGTH) return;
    latest.current = '';
    setResults(undefined);
    setSearching(false);
  };

  useEffect(() => {
    if (query.trim().length < MIN_QUERY_LENGTH) return;
    const pause = setTimeout(() => void search(query), TYPING_PAUSE_MS);
    return () => clearTimeout(pause);
  }, [query, search]);

  const price = (minor: number | null, currency: string): string =>
    minor === null ? t('noPrice') : formatMoney(minor, currency, locale);

  return (
    <div className="flex flex-col gap-4">
      <FormError result={result} />
      {theme.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('current')} data-testid="event-theme">
          {theme.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-3 rounded-md border border-border p-3"
            >
              <span className="flex items-center gap-3">
                {item.imageUrl === undefined ? null : (
                  <img src={item.imageUrl} alt="" className="size-10 rounded object-cover" />
                )}
                <span className="flex flex-col">
                  <span className="text-sm font-semibold">{item.name}</span>
                  <span className="text-xs text-foreground-muted">
                    {price(item.priceMinor, item.currency)}
                  </span>
                </span>
              </span>
              {locked ? null : (
                <form action={formAction}>
                  <EventFields csrf={csrf} eventId={eventId} />
                  {ids
                    .filter((id) => id !== item.id)
                    .map((id) => (
                      <input key={id} type="hidden" name="themeProductIds" value={id} />
                    ))}
                  <Button
                    type="submit"
                    variant="secondary"
                    size="sm"
                    loading={pending}
                    aria-label={t('remove', { name: item.name })}
                  >
                    {t('removeShort')}
                  </Button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}

      {locked ? null : full ? (
        <p className="text-sm text-foreground-muted" data-testid="theme-cap">
          {t('cap', { max })}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-end gap-2">
            <Input
              label={t('searchLabel')}
              value={query}
              onChange={(change) => type(change.target.value)}
              onKeyDown={(key) => {
                if (key.key === 'Enter') {
                  key.preventDefault();
                  void search(query);
                }
              }}
              containerClassName="flex-1"
              aria-controls={resultsId}
            />
            <Button
              type="button"
              variant="secondary"
              loading={searching}
              onClick={() => void search(query)}
            >
              {t('search')}
            </Button>
          </div>
          <div id={resultsId} aria-live="polite">
            {results === undefined ? null : results.length === 0 ? (
              <p className="text-sm text-foreground-muted">{t('noResults')}</p>
            ) : (
              <ul className="flex flex-col gap-2" aria-label={t('results')}>
                {results.map((product) => (
                  <li
                    key={product.id}
                    className="flex items-center justify-between gap-3 rounded-md border border-border p-3"
                  >
                    <span className="flex flex-col">
                      <span className="text-sm font-semibold">{product.name}</span>
                      <span className="text-xs text-foreground-muted">
                        {product.businessName} · {price(product.priceMinor, product.currency)}
                      </span>
                    </span>
                    {ids.includes(product.id) ? (
                      <span className="text-xs text-foreground-muted">{t('added')}</span>
                    ) : (
                      <form action={formAction}>
                        <EventFields csrf={csrf} eventId={eventId} />
                        {[...ids, product.id].map((id) => (
                          <input key={id} type="hidden" name="themeProductIds" value={id} />
                        ))}
                        <Button
                          type="submit"
                          size="sm"
                          loading={pending}
                          aria-label={t('add', { name: product.name })}
                        >
                          +
                        </Button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
