'use client';

/**
 * Step one of a request: what kind of job is it? (`SVC-1`, feature map §21
 * row 1: "AI service suggestion"; TASK-094c.)
 *
 * ## The suggestion proposes; the person chooses
 *
 * `POST /services/suggest` answers categories best first, from a model when an
 * administrator has written the prompt and from the taxonomy's names
 * otherwise (`aiAvailable` says which). Pressing one puts it in the picker —
 * it is never chosen for anybody, and a job that fits none of them is still
 * one the picker can file.
 *
 * ## Continue is a navigation
 *
 * The next step's questions are the chosen category's, read on the server, so
 * Continue is a plain `GET` to `?category=`. What was typed to be suggested a
 * category is kept in `sessionStorage` for the description on the next step —
 * a per-viewer convenience, read in a `try` and absent in a private window,
 * never the only copy of anything (the words are not in the URL, which would
 * put them in history and every log line).
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { ServiceSuggestions } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { suggestCategory } from '@/actions/services.actions';
import { CsrfField, FormError, errorFor } from '@/components/forms/form-parts';

/** Where the typed job waits for the next step's description. */
export const DESCRIBED_JOB_KEY = 'jeiger.services.described-job';

export interface CategoryChoice {
  readonly id: string;
  readonly name: string;
  readonly depth: number;
}

const FIELD =
  'rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function CategoryChooser({
  csrf,
  categories,
  business,
  initialCategoryId,
  signedIn,
}: {
  readonly csrf: string;
  readonly categories: readonly CategoryChoice[];
  readonly business: string | undefined;
  readonly initialCategoryId: string | undefined;
  readonly signedIn: boolean;
}): React.JSX.Element {
  const t = useTranslations('services.new');
  const [result, dispatch, pending] = useActionState<
    ActionResult<ServiceSuggestions> | undefined,
    FormData
  >(suggestCategory, IDLE);
  const [categoryId, setCategoryId] = useState(initialCategoryId ?? '');
  const [described, setDescribed] = useState('');
  const known = new Set(categories.map((category) => category.id));
  const suggestions =
    result?.ok === true ? result.data.suggestions.filter((s) => known.has(s.categoryId)) : [];

  return (
    <div className="flex flex-col gap-6">
      {signedIn ? (
        <form action={dispatch} className="flex flex-col gap-3" data-testid="suggest-form">
          <CsrfField token={csrf} />
          <label htmlFor="described-job" className="text-sm font-medium">
            {t('describe')}
          </label>
          <textarea
            id="described-job"
            name="description"
            rows={3}
            maxLength={5000}
            value={described}
            onChange={(event) => setDescribed(event.target.value)}
            aria-describedby="described-job-hint"
            className={FIELD}
            data-testid="suggest-description"
          />
          <p id="described-job-hint" className="text-xs text-foreground-muted">
            {errorFor(result, 'description') ?? t('describeHint')}
          </p>
          <FormError result={result} />
          <Button
            type="submit"
            variant="secondary"
            loading={pending}
            className="self-start"
            data-testid="suggest-submit"
          >
            {pending ? t('suggesting') : t('suggest')}
          </Button>
          {result?.ok === true ? (
            <div aria-live="polite" data-testid="suggestions">
              {suggestions.length === 0 ? (
                <p className="text-sm">{t('noSuggestion')}</p>
              ) : (
                <>
                  <p className="text-sm">
                    {result.data.aiAvailable ? t('suggestedByModel') : t('suggestedByNames')}
                  </p>
                  <ul className="mt-2 flex flex-wrap gap-2">
                    {suggestions.map((suggestion) => (
                      <li key={suggestion.categoryId}>
                        <Button
                          type="button"
                          size="sm"
                          variant={categoryId === suggestion.categoryId ? 'primary' : 'secondary'}
                          aria-pressed={categoryId === suggestion.categoryId}
                          onClick={() => setCategoryId(suggestion.categoryId)}
                          data-testid="suggestion"
                        >
                          {suggestion.name}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          ) : null}
        </form>
      ) : null}

      <form
        method="get"
        action="/projects/new"
        className="flex flex-col gap-3"
        data-testid="category-form"
        onSubmit={() => {
          try {
            if (described.trim() === '') sessionStorage.removeItem(DESCRIBED_JOB_KEY);
            else sessionStorage.setItem(DESCRIBED_JOB_KEY, described.trim());
          } catch {
            // Private window or blocked storage: the next step simply starts empty.
          }
        }}
      >
        {business === undefined ? null : <input type="hidden" name="business" value={business} />}
        <label htmlFor="project-category" className="text-sm font-medium">
          {t('category')}
        </label>
        {categories.length === 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="no-categories">
            {t('noCategories')}
          </p>
        ) : (
          <select
            id="project-category"
            name="category"
            required
            value={categoryId}
            onChange={(event) => setCategoryId(event.target.value)}
            className={FIELD}
            data-testid="project-category"
          >
            <option value="">{t('chooseCategory')}</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {`${' '.repeat(category.depth)}${category.name}`}
              </option>
            ))}
          </select>
        )}
        <Button
          type="submit"
          className="self-start"
          disabled={categoryId === ''}
          data-testid="category-continue"
        >
          {t('continue')}
        </Button>
      </form>
    </div>
  );
}
