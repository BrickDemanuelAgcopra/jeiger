/**
 * One SDK licence: its terms, whether its keys are served, its keys and a
 * month of its metered calls (TASK-107k · `MON-4`; TASK-107c's
 * `GET …/sdk/licences/:licenceId`, `…/keys`, `…/usage?month=`; ADR-172).
 *
 * The terms and the standing are JEIGER's and are **said, never moved**: the
 * state with JEIGER's reason, the engines with the route each answers on, the
 * per-minute limit every key shares and the term. Whether the keys are served
 * today is said in the gateway's order (`servingOf`: state, term, a failed
 * bill's 402).
 *
 * Keys are minted here — the secret drawn once, from the action's result —
 * while the licence has not ended, and revoked on a live key whatever the
 * licence's state. A month of usage is the days the meter counted, per engine,
 * and each engine's month once the hourly rollup computed it (`open` until
 * the month is final). The bills are their own page, on billing's key.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import { SDK_ENGINES, type SdkEngine, type SdkUsageMonth } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { MintKeyForm, RevokeKeyForm } from '@/components/sdk/sdk-forms';
import { SdkHeader } from '@/components/sdk/sdk-header';
import { DataTable } from '@/components/table';
import { can } from '@/lib/membership';
import {
  BILLING_TONES,
  ENGINE_ROUTES,
  KEY_TONES,
  LICENCE_TONES,
  SDK_PERMISSION,
  isId,
  laterMonth,
  mintable,
  previousMonth,
  revocable,
  sdkBillsPath,
  sdkLicencePath,
  sdkPath,
  servingOf,
  usageEngines,
  usageGrid,
  usageMonthOf,
} from '@/lib/sdk-view';
import { membership } from '@/lib/server/memberships';
import { sdkKeys, sdkLicence, sdkUsage } from '@/lib/server/sdk';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('sdk');
  return { title: t('licence.title') };
}

export default async function SdkLicencePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; licenceId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, licenceId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, SDK_PERMISSION)) return <PermissionRequired permission={SDK_PERMISSION} />;

  const now = new Date();
  const { month, adjusted } = usageMonthOf(query['month'], now);
  const [t, format, licence, keys, usage] = await Promise.all([
    getTranslations('sdk'),
    getFormatter(),
    isId(licenceId) ? sdkLicence(businessId, licenceId) : undefined,
    isId(licenceId) ? sdkKeys(businessId, licenceId) : undefined,
    isId(licenceId) ? sdkUsage(businessId, licenceId, month) : undefined,
  ]);

  const back = { href: sdkPath(businessId), label: t('back') };
  if (licence === undefined || keys === undefined || usage === undefined) {
    return <Missing title={t('licence.title')} back={back} words={t('licence.missing')} />;
  }
  if (!licence.ok) {
    return licence.reason === 'not_found' ? (
      <Missing title={t('licence.title')} back={back} words={t('licence.missing')} />
    ) : (
      <div className="flex flex-col gap-6">
        <SdkHeader title={t('licence.title')} back={back} done={query['done']} />
        <ReadNotice reason={licence.reason} />
      </div>
    );
  }

  const l = licence.data;
  const day = (value: string): string =>
    format.dateTime(new Date(`${value}T00:00:00Z`), { dateStyle: 'medium', timeZone: 'UTC' });
  const instant = (value: string): string =>
    format.dateTime(new Date(value), { dateStyle: 'medium', timeStyle: 'short' });
  const monthLabel = (value: string): string =>
    format.dateTime(new Date(`${value}-01T00:00:00Z`), {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  const serving = servingOf(l);
  const path = sdkLicencePath(businessId, l.id);
  const earlier = previousMonth(month);
  const later = laterMonth(month, now);

  return (
    <div className="flex flex-col gap-6">
      <SdkHeader title={l.name} description={t('licence.title')} back={back} done={query['done']} />

      <Panel title={t('licence.details')}>
        <dl className="grid gap-3 text-sm sm:grid-cols-2" data-testid="sdk-licence-details">
          <div>
            <dt className="text-foreground-muted">{t('licence.fields.state')}</dt>
            <dd>
              <Badge
                size="sm"
                tone={LICENCE_TONES[l.state]}
                data-testid="sdk-licence-state"
                data-state={l.state}
              >
                {t(`states.${l.state}`)}
              </Badge>
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('licence.fields.billing')}</dt>
            <dd>
              <Badge
                size="sm"
                tone={BILLING_TONES[l.billingStatus]}
                data-testid="sdk-licence-billing"
                data-status={l.billingStatus}
              >
                {t(`billing.${l.billingStatus}`)}
              </Badge>
            </dd>
          </div>
          {l.stateReason === null ? null : (
            <div className="sm:col-span-2">
              <dt className="text-foreground-muted">{t('licence.fields.reason')}</dt>
              <dd className="whitespace-pre-wrap" data-testid="sdk-licence-reason">
                {l.stateReason}
              </dd>
            </div>
          )}
          <div>
            <dt className="text-foreground-muted">{t('licence.fields.term')}</dt>
            <dd className="tabular-nums" data-testid="sdk-licence-term">
              {l.endsOn === null
                ? t('term.open', { from: day(l.startsOn) })
                : t('term.closed', { from: day(l.startsOn), to: day(l.endsOn) })}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('licence.fields.rate')}</dt>
            <dd className="tabular-nums" data-testid="sdk-licence-rate">
              {t('licence.rate', { count: l.rateLimitPerMinute })}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-foreground-muted">{t('licence.fields.engines')}</dt>
            <dd>
              <ul className="flex flex-col gap-1" data-testid="sdk-licence-engines">
                {l.engines.map((engine) => (
                  <li key={engine}>
                    {t(`engines.${engine}`)}{' '}
                    <code className="text-xs">POST {ENGINE_ROUTES[engine]}</code>
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        </dl>
        <p
          className={
            serving === 'served' ? 'mt-3 text-sm text-success' : 'mt-3 text-sm text-danger'
          }
          data-testid="sdk-licence-serving"
          data-serving={serving}
        >
          {t(`serving.${serving}`)}
        </p>
        <p className="mt-3 text-sm">
          <Link
            href={sdkBillsPath(businessId, l.id) as Route}
            prefetch={false}
            className="text-link underline underline-offset-2"
            data-testid="sdk-bills-link"
          >
            {t('licence.bills')}
          </Link>
        </p>
      </Panel>

      <Panel title={t('keys.heading')} description={t('keys.hint')}>
        <div className="flex flex-col gap-6">
          {!keys.ok ? (
            <ReadNotice reason={keys.reason} />
          ) : (
            <DataTable
              caption={t('keys.heading')}
              empty={t('keys.empty')}
              columns={[
                { key: 'name', header: t('keys.columns.name') },
                { key: 'prefix', header: t('keys.columns.prefix') },
                { key: 'cidrs', header: t('keys.columns.cidrs') },
                { key: 'status', header: t('keys.columns.status') },
                { key: 'used', header: t('keys.columns.used') },
                { key: 'revoke', header: t('keys.columns.revoke') },
              ]}
              rows={keys.data.items.map((key) => ({
                key: key.id,
                cells: {
                  name: <span data-testid={`sdk-key-name-${key.id}`}>{key.name}</span>,
                  prefix: <code className="text-xs">{key.prefix}…</code>,
                  cidrs:
                    key.allowedCidrs.length === 0 ? (
                      t('keys.anyAddress')
                    ) : (
                      <code className="text-xs" data-testid={`sdk-key-cidrs-${key.id}`}>
                        {key.allowedCidrs.join(', ')}
                      </code>
                    ),
                  status: (
                    <Badge
                      size="sm"
                      tone={KEY_TONES[key.status]}
                      data-testid={`sdk-key-status-${key.id}`}
                      data-status={key.status}
                    >
                      {t(`keys.statuses.${key.status}`)}
                    </Badge>
                  ),
                  used: key.lastUsedAt === null ? t('keys.neverUsed') : instant(key.lastUsedAt),
                  revoke: revocable(key.status) ? (
                    <RevokeKeyForm
                      businessId={businessId}
                      licenceId={l.id}
                      keyId={key.id}
                      keyName={key.name}
                      csrfField={<CsrfField />}
                    />
                  ) : key.revokedAt === null ? (
                    '—'
                  ) : (
                    t('keys.revokedOn', { date: instant(key.revokedAt) })
                  ),
                },
              }))}
            />
          )}
          {mintable(l.state) ? (
            <MintKeyForm
              // A landing (a revoke) remounts it, so a secret shown earlier does not outlive it.
              key={`${String(query['done'] ?? '')}:${isId(query['key']) ? query['key'] : ''}`}
              businessId={businessId}
              licenceId={l.id}
              csrfField={<CsrfField />}
            />
          ) : (
            <p className="text-sm text-foreground-muted" data-testid="sdk-key-ended">
              {t('keys.ended')}
            </p>
          )}
        </div>
      </Panel>

      <Panel title={t('usage.heading')} description={t('usage.hint')}>
        <div className="flex flex-col gap-4">
          <nav aria-label={t('usage.months')} className="flex flex-wrap items-center gap-4 text-sm">
            <Link
              href={`${path}?month=${earlier}` as Route}
              prefetch={false}
              className="text-link underline"
              data-testid="sdk-usage-earlier"
            >
              {t('usage.earlier', { month: monthLabel(earlier) })}
            </Link>
            <span className="font-medium" data-testid="sdk-usage-month" data-month={month}>
              {monthLabel(month)}
            </span>
            {later === null ? null : (
              <Link
                href={`${path}?month=${later}` as Route}
                prefetch={false}
                className="text-link underline"
                data-testid="sdk-usage-later"
              >
                {t('usage.later', { month: monthLabel(later) })}
              </Link>
            )}
          </nav>
          {adjusted ? (
            <p className="text-sm text-warning" data-testid="sdk-usage-adjusted">
              {t('usage.adjusted')}
            </p>
          ) : null}
          {!usage.ok ? (
            <ReadNotice reason={usage.reason} />
          ) : usage.data.days.length === 0 ? (
            <EmptyNotice>
              <span data-testid="sdk-usage-none">{t('usage.empty')}</span>
            </EmptyNotice>
          ) : (
            <UsageTables
              engines={usageEngines(l.engines, usage.data.days)}
              days={usageGrid(usage.data.days)}
              months={usage.data.months}
              t={t}
              day={day}
              instant={instant}
              number={(value) => format.number(value)}
            />
          )}
        </div>
      </Panel>
    </div>
  );
}

function UsageTables({
  engines,
  days,
  months,
  t,
  day,
  instant,
  number,
}: {
  readonly engines: readonly SdkEngine[];
  readonly days: ReturnType<typeof usageGrid>;
  readonly months: readonly SdkUsageMonth[];
  readonly t: Awaited<ReturnType<typeof getTranslations<'sdk'>>>;
  readonly day: (value: string) => string;
  readonly instant: (value: string) => string;
  readonly number: (value: number) => string;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-4">
      <DataTable
        caption={t('usage.daysCaption')}
        empty={t('usage.empty')}
        columns={[
          { key: 'day', header: t('usage.columns.day') },
          ...engines.map((engine) => ({
            key: engine,
            header: t(`engines.${engine}`),
            numeric: true,
          })),
        ]}
        rows={days.map((row) => ({
          key: row.day,
          cells: {
            day: day(row.day),
            // A cell per catalogue engine; the columns draw only the ones shown.
            ...(Object.fromEntries(
              SDK_ENGINES.map((engine) => [
                engine,
                <span key={engine} data-testid={`sdk-usage-${row.day}-${engine}`}>
                  {number(row.calls[engine])}
                </span>,
              ]),
            ) as Record<SdkEngine, React.ReactNode>),
          },
        }))}
      />
      {months.length === 0 ? (
        <p className="text-sm text-foreground-muted" data-testid="sdk-usage-unrolled">
          {t('usage.notRolledUp')}
        </p>
      ) : (
        <DataTable
          caption={t('usage.monthCaption')}
          empty={t('usage.notRolledUp')}
          columns={[
            { key: 'engine', header: t('usage.columns.engine') },
            { key: 'calls', header: t('usage.columns.calls'), numeric: true },
            { key: 'status', header: t('usage.columns.status') },
            { key: 'computed', header: t('usage.columns.computed') },
          ]}
          rows={months.map((row) => ({
            key: row.engine,
            cells: {
              engine: t(`engines.${row.engine}`),
              calls: <span data-testid={`sdk-usage-month-${row.engine}`}>{number(row.calls)}</span>,
              status: (
                <span data-testid={`sdk-usage-month-status-${row.engine}`} data-status={row.status}>
                  {t(`usage.statuses.${row.status}`)}
                </span>
              ),
              computed: instant(row.computedAt),
            },
          }))}
        />
      )}
    </div>
  );
}

async function Missing({
  title,
  back,
  words,
}: {
  readonly title: string;
  readonly back: { readonly href: string; readonly label: string };
  readonly words: string;
}): Promise<React.JSX.Element> {
  return (
    <div className="flex flex-col gap-6">
      <SdkHeader title={title} back={back} />
      <EmptyNotice>
        <span data-testid="sdk-licence-missing">{words}</span>
      </EmptyNotice>
    </div>
  );
}
