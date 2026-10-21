/**
 * "People also search for" — feature map §5 row 6 (P83d · TASK-083d).
 *
 * ## The heading says what this actually is
 *
 * The literal reading of §5's name is co-occurrence: two phrases one person
 * typed in one session. This platform cannot answer that and deliberately
 * never will — `search_query_stats` carries no account id and no session id
 * (PRD §12 q67), and `analytics_events` writes `null` into `user_id` on every
 * search — so there is nothing to co-occur *by*.
 *
 * What `GET /discovery/related` answers instead is how far two phrases'
 * **result sets** overlap (q574), which is a fact about the directory rather
 * than about people. So the heading is "searches that find similar things",
 * and the note under it says so in one line. A heading that said "people also
 * searched for" would be a claim about people that nothing here supports, and
 * the difference is the whole reason the table needs no erasure contributor.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import type { RelatedQuery } from '@jeiger/contracts';
import { buttonVariants } from '@jeiger/ui';

export async function RelatedQueries({
  related,
}: {
  readonly related: readonly RelatedQuery[];
}): Promise<React.JSX.Element | null> {
  if (related.length === 0) return null;
  const t = await getTranslations('search.related');

  return (
    <section
      aria-labelledby="related-heading"
      className="flex flex-col gap-2"
      data-testid="related-queries"
    >
      <h2 id="related-heading" className="type-h3 text-base">
        {t('heading')}
      </h2>
      <ul className="flex flex-wrap gap-2">
        {related.map((entry) => (
          <li key={entry.text}>
            <Link
              href={`/search?q=${encodeURIComponent(entry.text)}` as Route}
              className={buttonVariants({ variant: 'secondary', size: 'sm' })}
            >
              {entry.text}
            </Link>
          </li>
        ))}
      </ul>
      <p className="text-xs text-foreground-subtle">{t('note')}</p>
    </section>
  );
}
