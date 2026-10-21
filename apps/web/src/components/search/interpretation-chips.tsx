'use client';

/**
 * "Understood as …" — what `?nl=true` made of the phrase (`SRCH-2`, feature
 * map §5 row 3 · P83d).
 *
 * ## Every chip comes off, and taking one off pins the rest
 *
 * The API merges an interpretation server-side and answers `interpreted` so a
 * reader can take it back off — but there is nothing to take off while the
 * filters live only in the response. So each chip's ✕ writes the **rest** of
 * the interpretation into the address bar explicitly and drops `nl`, turning
 * the guess into an ordinary search the reader now owns. From there the filter
 * panel handles it like any other filter, which is the point: there is one
 * mechanism for "what is applied", not two.
 *
 * ## Nothing is resolved to a label here
 *
 * A chip says `categoryIds` and the count, not "Italian restaurants": the
 * interpretation carries ids and this app has no catalogue to turn a location
 * id into a city name without a round trip per chip. `inferred` is the
 * model's own short description of what it read, so that is rendered instead —
 * it is the sentence a reader can actually check.
 *
 * ## An interpretation that understood nothing renders nothing
 *
 * The API drops anything it could not resolve against the taxonomy and the
 * geography this deployment carries — an ambiguous place name is dropped
 * rather than guessed (PRD §12 q568) — so an empty interpretation is the
 * normal outcome of an ordinary phrase, not a failure worth a notice.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { useTranslations } from 'next-intl';
import { Icon } from '@jeiger/ui';
import type { SearchInterpretation } from '@jeiger/contracts';

import { interpretedFields, pinInterpretation } from '@/lib/search-params';
import { glassPanel } from '@/lib/glass';

export interface InterpretationChipsProps {
  readonly interpreted: SearchInterpretation;
  /** The current address bar, so a removal keeps everything else. */
  readonly params: string;
}

export function InterpretationChips({
  interpreted,
  params,
}: InterpretationChipsProps): React.JSX.Element | null {
  const t = useTranslations('search.interpreted');
  const current = new URLSearchParams(params);
  const fields = interpretedFields(interpreted);

  if (fields.length === 0) return null;

  const href = (omit?: (typeof fields)[number]): Route => {
    const next = pinInterpretation(current, interpreted, omit);
    return (next.size === 0 ? '/search' : `/search?${next.toString()}`) as Route;
  };

  return (
    <section
      aria-labelledby="nl-interpreted-heading"
      className={glassPanel('flex flex-wrap items-center gap-2 p-3')}
      data-testid="nl-interpreted"
    >
      <h2 id="nl-interpreted-heading" className="type-label text-xs">
        {t('heading')}
      </h2>

      {fields.map((field) => (
        <span
          key={field}
          className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs"
        >
          {t(`field.${field}`, { count: countOf(interpreted[field]) })}
          <Link
            href={href(field)}
            aria-label={t('remove', { filter: t(`field.${field}`, { count: 1 }) })}
            className="rounded-full p-0.5 hover:bg-surface-muted"
          >
            <Icon name="x" className="size-3" />
          </Link>
        </span>
      ))}

      {interpreted.inferred.length === 0 ? null : (
        <p className="w-full text-xs text-foreground-muted">
          {t('inferred', { list: interpreted.inferred.join(' · ') })}
        </p>
      )}

      <p className="w-full text-xs">
        <Link href={href()} className="underline underline-offset-4">
          {t('pin')}
        </Link>
      </p>
    </section>
  );
}

/** A list's length, or 1 for a scalar — the plural the chip's copy takes. */
function countOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 1;
}
