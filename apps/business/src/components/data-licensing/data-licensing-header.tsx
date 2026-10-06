/**
 * What every Data licensing page starts with (TASK-106r): the title, a way
 * back to the section when this is not its front page, and the outcome a
 * redirect carried — read from the closed `DATA_LICENSING_OUTCOMES` list, so
 * a URL cannot put words on the page.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/panel';
import { dataLicensingOutcomeOf } from '@/lib/data-licensing-view';

export async function DataLicensingHeader({
  title,
  description,
  back,
  done,
}: {
  readonly title: string;
  readonly description: string;
  /** Where "back" goes, or `null` on the section's front page. */
  readonly back: { readonly href: string; readonly label: string } | null;
  /** The raw `?done=` value; anything outside the closed list shows nothing. */
  readonly done: unknown;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('dataLicensing');
  const outcome = dataLicensingOutcomeOf(done);
  return (
    <div className="flex flex-col gap-3">
      {back === null ? null : (
        <p className="text-sm">
          <Link
            href={back.href as Route}
            prefetch={false}
            className="text-link underline underline-offset-2"
            data-testid="data-licensing-back"
          >
            {back.label}
          </Link>
        </p>
      )}
      <PageHeader title={title} description={description} />
      {outcome === undefined ? null : (
        <output
          className="block text-sm text-success"
          data-testid="data-licensing-done"
          data-outcome={outcome}
        >
          {t(`done.${outcome}`)}
        </output>
      )}
    </div>
  );
}
