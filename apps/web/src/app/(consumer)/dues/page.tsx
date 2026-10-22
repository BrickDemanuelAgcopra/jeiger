/**
 * `/dues` — _My dues_ (`RSVP-5`; TASK-103c; feature map §14 row 7, Consumer
 * column; ADR-150).
 *
 * Every group the account pays, or has paid, dues to, from `GET /me/dues`,
 * each named from the group's own public read — what this viewer may see of
 * it — so a group that has since gone private or been removed says so rather
 * than borrowing a name. Nothing is paid or cancelled here: each row links to
 * its group page, where the dues panel draws the controls from the same
 * decision the phone uses, so there is one place a payment can be made.
 *
 * Reached from the groups hub, from the dues panel, and from every dues
 * notice (`DUES_DEEP_LINK_TEMPLATE` is the group page, which links here).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { groupHref, MY_DUES_PATH } from '@/lib/giving-view';
import { isRefused, myDues } from '@/lib/server/giving';
import { groupBySlug } from '@/lib/server/groups';
import { hasSessionCookie } from '@/lib/server/session';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('giving.myDues');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function MyDuesPage(): Promise<React.JSX.Element> {
  if (!(await hasSessionCookie())) redirect(`/login?next=${encodeURIComponent(MY_DUES_PATH)}`);

  const [t, tDues, locale, dues] = await Promise.all([
    getTranslations('giving.myDues'),
    getTranslations('giving.dues'),
    getLocale(),
    myDues(),
  ]);
  const rows = dues === null || isRefused(dues) ? [] : dues;
  // `GET /groups/:idOrSlug` takes an id too; each is `cache()`d per request.
  const groups = await Promise.all(rows.map(async (row) => groupBySlug(row.groupId)));
  const day = (iso: string | null): string =>
    iso === null
      ? ''
      : new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <h1 className="type-h1">{t('title')}</h1>

      {dues !== null && isRefused(dues) ? (
        <p className="text-sm" data-testid="my-dues-refused">
          {dues.message}
        </p>
      ) : rows.length === 0 ? (
        <p className={glassPanel('text-sm text-foreground-muted p-4')} data-testid="my-dues-empty">
          {t('empty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row, index) => {
            const group = groups[index] ?? null;
            const status =
              row.cancelAtPeriodEnd && row.currentPeriodEnd !== null
                ? tDues('status.endsAt', { date: day(row.currentPeriodEnd) })
                : row.status === 'trialing'
                  ? tDues('status.trialing', { date: day(row.trialEndsAt) })
                  : row.status === 'active'
                    ? tDues('status.active', { date: day(row.currentPeriodEnd) })
                    : row.status === 'past_due'
                      ? row.openCharge?.nextRetryAt == null
                        ? tDues('status.pastDueNoRetry')
                        : tDues('status.past_due', { date: day(row.openCharge.nextRetryAt) })
                      : tDues(`status.${row.status}`);
            return (
              <li
                key={row.id}
                className={glassPanel('flex flex-col gap-2 p-4')}
                data-testid="my-dues-row"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{group?.name ?? t('unknownGroup')}</p>
                  <Badge size="sm">{tDues(`badge.${row.status}`)}</Badge>
                  <span className="text-xs text-foreground-muted">
                    {t(`interval.${row.interval}`)}
                  </span>
                </div>
                <p className="text-sm">{status}</p>
                {row.openCharge === null || row.status === 'pending' ? null : (
                  <p className="text-sm font-medium tabular-nums">
                    {tDues('owed', {
                      total: formatMoney(
                        row.openCharge.totalMinor,
                        row.openCharge.currency,
                        locale,
                      ),
                    })}
                  </p>
                )}
                {group === null ? null : (
                  <Link
                    href={groupHref(group.slug)}
                    className="self-start text-sm underline underline-offset-4"
                  >
                    {t('openGroup', { name: group.name })}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
