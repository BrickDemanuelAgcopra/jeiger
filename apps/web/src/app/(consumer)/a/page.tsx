/**
 * `/a?link=` — where an affiliate link that could not be followed lands
 * (TASK-106p · `MON-4`; `/a/:code` is the route handler that follows one).
 *
 * Each end is a **sentence** rather than a `notFound()` (the P53 rule for a
 * page opened from a message), read from a closed list so a URL cannot put
 * words on the page; the code is never carried here. `unavailable` covers
 * every link the API will not follow — one reason, so a code cannot be probed
 * for which (q1112) — and `failed` a link that could not be asked about. The
 * page is `noindex` and offers the directory instead.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

const ENDS = ['unavailable', 'failed'] as const;
type End = (typeof ENDS)[number];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('affiliateLink');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function AffiliateLinkEndPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t] = await Promise.all([searchParams, getTranslations('affiliateLink')]);
  const raw = query['link'];
  const end: End = (ENDS as readonly unknown[]).includes(raw) ? (raw as End) : 'unavailable';
  return (
    <div className="flex max-w-md flex-col gap-3">
      <h1 className="type-h1">{t('heading')}</h1>
      <p className="type-body-sm text-foreground-muted" data-testid={`affiliate-link-${end}`}>
        {t(`ends.${end}`)}
      </p>
      <Link
        href={'/search' as Route}
        className="type-body-sm text-link underline underline-offset-2"
      >
        {t('browse')}
      </Link>
    </div>
  );
}
