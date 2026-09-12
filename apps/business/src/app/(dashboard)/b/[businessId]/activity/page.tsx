/**
 * The business activity log (`TASK-033`).
 *
 * Every change to this listing and who made it — the listing's own edits, its
 * venue and product changes, its submissions, verifications and closures, its
 * team grants, and any administrator action on it. `admin_audit` is append-only
 * by database trigger, and there is no write route of any kind.
 *
 * ## Keyset paging, and why the "show more" is a link
 *
 * The table only grows at the head, so an offset into it would skip rows as new
 * ones arrive. The cursor is opaque and travels in the URL, which means a page
 * of the log can be linked to — useful when somebody is asking a colleague
 * "what happened here?".
 *
 * ## `actorId` is an id, not a name
 *
 * No route resolves another account's display name for a business, and
 * inventing one would be a business able to look up any account on the
 * platform. `null` means a job rather than a person, which is a fact worth
 * keeping rather than papering over.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';

import { EmptyNotice, PageHeader, Panel, ReadNotice, TableScroll } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { activity } from '@/lib/server/activity';
import { businessPath } from '@/lib/routes';
import { membership } from '@/lib/server/memberships';

const EDIT = 'permission.business.edit';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('activity');
  return { title: t('title') };
}

export default async function ActivityPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t, format] = await Promise.all([
    params,
    searchParams,
    getTranslations('activity'),
    getFormatter(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, EDIT)) return <PermissionRequired permission={EDIT} />;

  const cursor = typeof query['cursor'] === 'string' ? query['cursor'] : undefined;
  const page = await activity(businessId, { cursor });

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('title')}>
        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : page.data.items.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <>
            <TableScroll>
              <table className="w-full min-w-[42rem] border-collapse text-sm">
                <caption className="sr-only">{t('title')}</caption>
                <thead>
                  <tr className="border-b border-border text-left">
                    <th scope="col" className="py-2 pr-4 font-medium">
                      {t('when')}
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      {t('what')}
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      {t('who')}
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      {t('details')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {page.data.items.map((entry) => (
                    <tr key={entry.id} className="border-b border-border align-top last:border-0">
                      <td className="py-2 pr-4 whitespace-nowrap">
                        {format.dateTime(new Date(entry.at), 'stamp')}
                      </td>
                      <td className="py-2 pr-4 font-mono text-xs">{entry.action}</td>
                      <td className="py-2 pr-4 font-mono text-xs">
                        {entry.actorId ?? t('system')}
                      </td>
                      <td className="py-2">
                        <details>
                          <summary className="cursor-pointer text-xs text-foreground-muted">
                            {entry.entityType}
                          </summary>
                          <pre className="mt-1 max-w-xl overflow-x-auto rounded-md bg-surface-muted p-2 text-xs">
                            {JSON.stringify({ before: entry.before, after: entry.after }, null, 2)}
                          </pre>
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>

            {page.data.nextCursor === null ? null : (
              <Link
                className="mt-4 inline-block text-link underline underline-offset-2"
                href={
                  `${businessPath(businessId, 'activity')}?cursor=${encodeURIComponent(page.data.nextCursor)}` as Route
                }
              >
                {t('more')}
              </Link>
            )}
          </>
        )}
      </Panel>
    </>
  );
}
