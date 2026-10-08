/**
 * What every White-label brands page starts with (TASK-107f): a way back when
 * this is not the section's front page, the title, and the outcome a redirect
 * carried — read from the closed `BRAND_OUTCOMES` list, so a URL cannot put
 * words on the page.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/panel';
import { brandOutcomeOf } from '@/lib/brands-view';

export async function BrandsHeader({
  title,
  description,
  back,
  done,
}: {
  readonly title: string;
  readonly description?: string;
  /** Where "back" goes, or `null` on the section's front page. */
  readonly back: { readonly href: string; readonly label: string } | null;
  /** The raw `?done=` value; anything outside the closed list shows nothing. */
  readonly done?: unknown;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('brands');
  const outcome = brandOutcomeOf(done);
  return (
    <div className="flex flex-col gap-3">
      {back === null ? null : (
        <p className="text-sm">
          <Link
            href={back.href as Route}
            prefetch={false}
            className="text-link underline underline-offset-2"
            data-testid="brands-back"
          >
            {back.label}
          </Link>
        </p>
      )}
      <PageHeader title={title} {...(description === undefined ? {} : { description })} />
      {outcome === undefined ? null : (
        <output
          className="block text-sm text-success"
          data-testid="brands-done"
          data-outcome={outcome}
        >
          {t(`done.${outcome}`)}
        </output>
      )}
    </div>
  );
}
