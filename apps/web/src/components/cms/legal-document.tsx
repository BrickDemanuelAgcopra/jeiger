/**
 * One version of a legal document, as its page draws it (P90b · `CMS-1`;
 * feature map §35 row 3). Shared by `/legal/:kind` and
 * `/legal/:kind/versions/:version`, which differ only in which version they
 * read.
 *
 * The version and the date it took effect are stated at the top, because a
 * legal text without them cannot be quoted back to anybody. A superseded
 * version says so and links to the current one — it stays readable, since an
 * account's acceptance names it.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { LegalDocumentView } from '@jeiger/contracts';

import { CmsBlocks } from '@/components/cms/cms-blocks';
import { legalPath } from '@/lib/cms-view';
import { glassPanel } from '@/lib/glass';

export async function LegalDocumentArticle({
  document,
}: {
  readonly document: LegalDocumentView;
}): Promise<React.JSX.Element> {
  const [t, format] = await Promise.all([getTranslations('cms'), getFormatter()]);
  const effective = format.dateTime(new Date(document.publishedAt), { dateStyle: 'long' });

  return (
    <article
      className={glassPanel('mx-auto flex max-w-3xl flex-col gap-6 p-6 sm:p-8')}
      data-legal-kind={document.kind}
      data-legal-version={document.version}
    >
      <header className="flex flex-col gap-2">
        <h1 className="type-h1">{document.title}</h1>
        <p className="text-sm text-foreground-muted">
          {t('legalVersion', { version: document.version })} ·{' '}
          <time dateTime={document.publishedAt}>{t('legalEffective', { date: effective })}</time>
        </p>
        {document.superseded ? (
          <p
            role="note"
            className="rounded-md border border-warning bg-warning-soft px-3 py-2 text-sm"
          >
            {t('legalSuperseded')}{' '}
            <Link href={legalPath(document.kind) as Route} className="underline underline-offset-4">
              {t('legalReadCurrent')}
            </Link>
          </p>
        ) : null}
        {document.changeSummary === null ? null : (
          <section aria-label={t('legalChanges')} className="rounded-md bg-surface-muted p-4">
            <h2 className="font-semibold">{t('legalChanges')}</h2>
            <p className="whitespace-pre-line text-sm">{document.changeSummary}</p>
          </section>
        )}
      </header>
      <CmsBlocks blocks={document.blocks} />
    </article>
  );
}

/** A kind nobody has published yet: a sentence, not a 404 — the kind itself is public knowledge. */
export async function LegalNotPublished(): Promise<React.JSX.Element> {
  const t = await getTranslations('cms');
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-2">
      <h1 className="type-h1">{t('legalNotPublishedTitle')}</h1>
      <p className="text-foreground-muted">{t('legalNotPublished')}</p>
    </div>
  );
}
