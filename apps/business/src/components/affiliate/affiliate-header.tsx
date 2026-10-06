/**
 * What both affiliate pages start with (TASK-106p): the title, a line linking
 * the other section when this member may open it, and the outcome a redirect
 * carried — read from the closed `AFFILIATE_OUTCOMES` list, so a URL cannot
 * put words on the page.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/panel';
import { affiliateOutcomeOf } from '@/lib/affiliate-view';

export async function AffiliateHeader({
  title,
  description,
  other,
  done,
}: {
  readonly title: string;
  readonly description: string;
  /** The other section, when this member holds its permission. */
  readonly other: { readonly href: string; readonly label: string } | null;
  /** The raw `?done=` value; anything outside the closed list shows nothing. */
  readonly done: unknown;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('affiliate');
  const outcome = affiliateOutcomeOf(done);
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title={title} description={description} />
      {other === null ? null : (
        <p className="text-sm">
          <Link
            href={other.href as Route}
            prefetch={false}
            className="text-link underline underline-offset-2"
            data-testid="affiliate-other-section"
          >
            {other.label}
          </Link>
        </p>
      )}
      {outcome === undefined ? null : (
        <output
          className="block text-sm text-success"
          data-testid="affiliate-done"
          data-outcome={outcome}
        >
          {t(`done.${outcome}`)}
        </output>
      )}
    </div>
  );
}
