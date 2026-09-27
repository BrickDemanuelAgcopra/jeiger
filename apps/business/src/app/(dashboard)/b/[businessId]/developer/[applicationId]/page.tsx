/**
 * One API application (P93c · feature map §36 row 2; §39 "keys, usage &
 * billing"): its settings, API keys, OAuth clients and a month's usage.
 *
 * ## Starting is gated, stopping never is
 *
 * A new key or client asks `api.access` of the owner's plan, the application
 * being active and the live-credential cap (`credentialStartRefusal`, from the
 * rules read) — and the scopes offered are the ones its tier sells. Revoking,
 * renaming and reading are drawn whatever the plan says, because a lapsed plan
 * must not strand a leaked key (the controller's rule). A `past_due`
 * application's calls answer 402 until its failed invoice is paid; the page
 * says so and links to the Billing tab, where the payer pays it.
 *
 * ## Usage is a month in UTC
 *
 * `?month=YYYY-MM` (the current UTC month by default); the days are what the
 * meter wrote, the totals are the rollup that is billed, `null` until it has
 * run — drawn as "not counted yet", never as zero.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { connection } from 'next/server';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import {
  PUBLIC_API_RESOURCES,
  type ApiKey,
  type ApiOauthClient,
  type PublicApiResource,
} from '@jeiger/contracts';

import { revokeCredential } from '@/actions/developer.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { CsrfField } from '@/components/csrf-field';
import { ApplicationForm } from '@/components/developer/application-form';
import { CredentialForm } from '@/components/developer/credential-form';
import { DeveloperHeader } from '@/components/developer/developer-header';
import { StartRefusalNotice } from '@/components/developer/start-refusal';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { Dash, DataTable } from '@/components/table';
import {
  DEVELOPER_PERMISSION,
  developerApplicationPath,
  developerTabPath,
} from '@/lib/developer-nav';
import {
  adjacentMonths,
  allowancePercent,
  credentialStartRefusal,
  formatInstant,
  sellableScopes,
  usageMonthOf,
  usageRows,
  versionChoices,
  type UsageRow,
} from '@/lib/developer-view';
import { can } from '@/lib/membership';
import {
  application,
  applicationClients,
  applicationKeys,
  applicationUsage,
  developerRules,
  plansOnSale,
} from '@/lib/server/developer';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('applications.one') };
}

export default async function DeveloperApplicationPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; applicationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, applicationId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DEVELOPER_PERMISSION)) {
    return <PermissionRequired permission={DEVELOPER_PERMISSION} />;
  }

  await connection();
  const month = usageMonthOf(query['month'], new Date());
  const [t, locale, app, rules, plans, keys, clients, usage] = await Promise.all([
    getTranslations('developer'),
    getLocale(),
    application(businessId, applicationId),
    developerRules(businessId),
    plansOnSale(businessId),
    applicationKeys(businessId, applicationId),
    applicationClients(businessId, applicationId),
    applicationUsage(businessId, applicationId, month),
  ]);
  if (!app.ok && app.reason === 'not_found') notFound();

  const header = (
    <DeveloperHeader
      businessId={businessId}
      permissions={mine.permissions}
      active=""
      done={query['done']}
    />
  );
  if (!app.ok) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <ReadNotice reason={app.reason} />
      </div>
    );
  }

  const plan = plans.ok ? plans.data.find((entry) => entry.id === app.data.apiPlanId) : undefined;
  const live =
    (keys.ok ? keys.data.filter((key) => key.status === 'active').length : 0) +
    (clients.ok ? clients.data.filter((client) => client.status === 'active').length : 0);
  const startRefusal = rules.ok ? credentialStartRefusal(rules.data, app.data, live) : null;
  const scopes = sellableScopes(plan);
  const csrf = <CsrfField />;
  const pages = adjacentMonths(month);
  const monthHref = (value: string): Route =>
    `${developerApplicationPath(businessId, applicationId)}?month=${value}` as Route;

  return (
    <div className="flex flex-col gap-6">
      {header}

      <Panel
        title={app.data.name}
        description={app.data.description ?? undefined}
        actions={
          <span className="flex flex-wrap gap-1">
            <Badge size="sm" data-testid="application-status" data-status={app.data.status}>
              {t(`applicationStatuses.${app.data.status}`)}
            </Badge>
            <Badge
              size="sm"
              tone={app.data.billingStatus === 'past_due' ? 'danger' : 'neutral'}
              data-testid="application-billing-status"
              data-status={app.data.billingStatus}
            >
              {t(`billingStatuses.${app.data.billingStatus}`)}
            </Badge>
          </span>
        }
      >
        <div className="flex flex-col gap-4">
          {app.data.status === 'suspended' ? (
            <p className="text-sm text-danger" data-testid="application-suspended">
              {t('applications.suspended', {
                reason: app.data.suspendedReason ?? t('applications.noReason'),
              })}
            </p>
          ) : null}
          {app.data.billingStatus === 'past_due' ? (
            <p className="text-sm text-danger" data-testid="application-past-due">
              {t('applications.pastDue')}{' '}
              <Link
                href={developerTabPath(businessId, 'billing') as Route}
                className="text-link underline underline-offset-2"
              >
                {t('tabs.billing')}
              </Link>
            </p>
          ) : null}
          {!rules.ok ? (
            <ReadNotice reason={rules.reason} />
          ) : (
            <ApplicationForm
              key={app.data.updatedAt}
              businessId={businessId}
              plans={plans.ok ? plans.data : []}
              versions={versionChoices(rules.data, app.data.apiVersion)}
              application={app.data}
              csrfField={csrf}
            />
          )}
        </div>
      </Panel>

      <Panel title={t('credentials.keys')} description={t('credentials.keysHint')}>
        <div className="flex flex-col gap-4">
          {!keys.ok ? (
            <ReadNotice reason={keys.reason} />
          ) : (
            <CredentialTable
              kind="key"
              rows={keys.data}
              businessId={businessId}
              applicationId={applicationId}
              locale={locale}
              csrf={csrf}
            />
          )}
          <NewCredential
            kind="key"
            refusal={startRefusal}
            scopes={scopes}
            businessId={businessId}
            applicationId={applicationId}
            csrf={csrf}
          />
        </div>
      </Panel>

      <Panel title={t('credentials.clients')} description={t('credentials.clientsHint')}>
        <div className="flex flex-col gap-4">
          {!clients.ok ? (
            <ReadNotice reason={clients.reason} />
          ) : (
            <CredentialTable
              kind="client"
              rows={clients.data}
              businessId={businessId}
              applicationId={applicationId}
              locale={locale}
              csrf={csrf}
            />
          )}
          <NewCredential
            kind="client"
            refusal={startRefusal}
            scopes={scopes}
            businessId={businessId}
            applicationId={applicationId}
            csrf={csrf}
          />
        </div>
      </Panel>

      <Panel
        title={t('usage.heading', { month })}
        description={t('usage.hint')}
        actions={
          <nav aria-label={t('usage.months')} className="flex gap-3 text-sm">
            <Link href={monthHref(pages.previous)} className="text-link underline">
              {t('usage.previous')}
            </Link>
            <Link href={monthHref(pages.next)} className="text-link underline">
              {t('usage.next')}
            </Link>
          </nav>
        }
      >
        {!usage.ok ? (
          <ReadNotice reason={usage.reason} />
        ) : (
          <div className="flex flex-col gap-4" data-testid="application-usage">
            {usage.data.totals === null ? (
              <p className="text-sm text-foreground-muted" data-testid="usage-not-counted">
                {t('usage.notCounted')}
              </p>
            ) : (
              <dl className="grid gap-3 text-sm sm:grid-cols-4">
                <div>
                  <dt className="text-foreground-muted">{t('usage.calls')}</dt>
                  <dd className="tabular-nums" data-testid="usage-calls">
                    {usage.data.totals.calls.toLocaleString(locale)}
                  </dd>
                </div>
                <div>
                  <dt className="text-foreground-muted">{t('usage.included')}</dt>
                  <dd className="tabular-nums">
                    {usage.data.totals.includedCalls.toLocaleString(locale)}
                    {(() => {
                      const percent = allowancePercent(
                        usage.data.totals.calls,
                        usage.data.totals.includedCalls,
                      );
                      return percent === null ? null : ` · ${t('usage.percent', { percent })}`;
                    })()}
                  </dd>
                </div>
                <div>
                  <dt className="text-foreground-muted">{t('usage.overage')}</dt>
                  <dd className="tabular-nums">
                    {usage.data.totals.overageCalls.toLocaleString(locale)} ·{' '}
                    {formatMoney(
                      usage.data.totals.overageAmountMinor,
                      usage.data.totals.currency,
                      locale,
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-foreground-muted">{t('usage.month')}</dt>
                  <dd>{t(`usage.monthStatuses.${usage.data.totals.status}`)}</dd>
                </div>
              </dl>
            )}
            <DataTable
              caption={t('usage.heading', { month })}
              empty={t('usage.empty')}
              columns={[
                { key: 'day', header: t('usage.day'), mono: true },
                ...PUBLIC_API_RESOURCES.map((resource) => ({
                  key: resource,
                  header: t(`resources.${resource}`),
                  numeric: true,
                })),
                { key: 'total', header: t('usage.total'), numeric: true },
              ]}
              rows={usageRows(usage.data.days).map((row) => ({
                key: row.day,
                cells: {
                  day: row.day,
                  ...resourceCells(row, locale),
                  total: row.total.toLocaleString(locale),
                },
              }))}
            />
          </div>
        )}
      </Panel>
    </div>
  );
}

/** One count per resource — a literal, so a resource added to the catalogue is a compile error here. */
function resourceCells(
  row: UsageRow,
  locale: string,
): Readonly<Record<PublicApiResource, React.ReactNode>> {
  const cell = (resource: PublicApiResource): React.ReactNode => {
    const calls = row.byResource[resource];
    return calls === undefined ? <Dash /> : calls.toLocaleString(locale);
  };
  return {
    places: cell('places'),
    events: cell('events'),
    products: cell('products'),
    leads: cell('leads'),
  };
}

async function NewCredential({
  kind,
  refusal,
  scopes,
  businessId,
  applicationId,
  csrf,
}: {
  readonly kind: 'key' | 'client';
  readonly refusal: ReturnType<typeof credentialStartRefusal>;
  readonly scopes: ReturnType<typeof sellableScopes>;
  readonly businessId: string;
  readonly applicationId: string;
  readonly csrf: React.ReactNode;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('developer.credentials');
  const testId = kind === 'key' ? 'key-start-refused' : 'client-start-refused';
  if (refusal !== null) return <StartRefusalNotice refusal={refusal} testId={testId} />;
  if (scopes.length === 0) {
    return (
      <p className="text-sm text-foreground-muted" data-testid={testId} data-refusal="no_scopes">
        {t('noScopes')}
      </p>
    );
  }
  return (
    <CredentialForm
      kind={kind}
      businessId={businessId}
      applicationId={applicationId}
      scopes={scopes}
      csrfField={csrf}
    />
  );
}

async function CredentialTable({
  kind,
  rows,
  businessId,
  applicationId,
  locale,
  csrf,
}: {
  readonly kind: 'key' | 'client';
  readonly rows: readonly (ApiKey | ApiOauthClient)[];
  readonly businessId: string;
  readonly applicationId: string;
  readonly locale: string;
  readonly csrf: React.ReactNode;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('developer');
  return (
    <DataTable
      caption={kind === 'key' ? t('credentials.keys') : t('credentials.clients')}
      empty={kind === 'key' ? t('credentials.keysEmpty') : t('credentials.clientsEmpty')}
      columns={[
        { key: 'name', header: t('credentials.name') },
        {
          key: 'id',
          header: kind === 'key' ? t('credentials.prefix') : t('credentials.clientId'),
          mono: true,
        },
        { key: 'scopes', header: t('credentials.scopes'), mono: true },
        { key: 'used', header: t('credentials.lastUsed') },
        { key: 'status', header: t('credentials.status') },
        { key: 'revoke', header: '' },
      ]}
      rows={rows.map((row) => ({
        key: row.id,
        cells: {
          name: row.name,
          id: 'prefix' in row ? `${row.prefix}…` : row.clientId,
          scopes: row.scopes.join(' '),
          used:
            'lastUsedAt' in row && row.lastUsedAt !== null ? (
              formatInstant(row.lastUsedAt, locale)
            ) : (
              <Dash />
            ),
          status: (
            <Badge size="sm" data-testid={`credential-status-${row.id}`} data-status={row.status}>
              {t(`credentialStatuses.${row.status}`)}
            </Badge>
          ),
          revoke:
            row.status === 'active' ? (
              <ActionForm
                action={revokeCredential}
                csrfField={csrf}
                hidden={{ businessId, applicationId, credentialId: row.id, kind }}
                label={t('credentials.revokeNamed', { name: row.name })}
                className="flex flex-col gap-1"
              >
                <Submit size="sm" variant="danger" data-testid={`credential-revoke-${row.id}`}>
                  {t('credentials.revoke')}
                </Submit>
              </ActionForm>
            ) : null,
        },
      }))}
    />
  );
}
