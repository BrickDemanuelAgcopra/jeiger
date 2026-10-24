/**
 * §5 row 6's "suggested interests" (P83d · TASK-083d).
 *
 * Taxonomy **topics**, with how many indexed rows sit under each — which is
 * what `GET /discovery/interests` answers and is deliberately not the profile's
 * `interests` catalogue. Those are three vocabularies and only two are bridged
 * (PRD §12 q573): a topic slug is not an interest key, and treating them as one
 * would rank on a coincidence.
 *
 * The count is rendered because it is the difference between a topic worth
 * following and one nobody has posted under — a chip with nothing behind it is
 * the empty-control problem in miniature.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import type { SuggestedInterest } from '@jeiger/contracts';
import { buttonVariants, cn } from '@jeiger/ui';

export async function SuggestedInterests({
  interests,
}: {
  readonly interests: readonly SuggestedInterest[];
}): Promise<React.JSX.Element | null> {
  if (interests.length === 0) return null;
  const t = await getTranslations('search.discovery');

  return (
    <section
      aria-labelledby="interests-heading"
      className="flex flex-col gap-2"
      data-testid="suggested-interests"
    >
      <h2 id="interests-heading" className="type-h3 text-base">
        {t('interests')}
      </h2>
      <ul className="flex flex-wrap gap-2">
        {interests.map((interest) => (
          <li key={interest.topicId}>
            <Link
              href={`/search?topicIds=${encodeURIComponent(interest.topicId)}` as Route}
              className={cn(
                buttonVariants({ variant: 'secondary', size: 'sm' }),
                'items-baseline gap-1.5',
              )}
            >
              {interest.label}
              <span className="text-xs text-foreground-subtle">{interest.documentCount}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
