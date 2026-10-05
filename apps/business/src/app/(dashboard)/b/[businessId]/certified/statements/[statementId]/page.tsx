/**
 * One partner statement: its arithmetic, why it failed, its commission lines,
 * and — when it failed — paying it by hand, the way out of `past_due`
 * (TASK-106g · `MON-3`; ADR-163 §2–§4).
 *
 * The figures are the stored ones and never recomputed here:
 * `membership + commission + credit brought = charged + credit carried`
 * (`partnerStatementTermsOf`), and a negative total charges nothing and
 * carries the difference forward as a credit rather than refunding it
 * (PRD §12 q1104). Pay is drawn where `partnerStatementPayable` says — the
 * service's own check.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { CertifiedHeader } from '@/components/certified/certified-header';
import { StatementPay } from '@/components/certified/certified-forms';
import { CsrfField } from '@/components/csrf-field';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import {
  CERTIFIED_PERMISSION,
  certifiedJobPath,
  certifiedStatementPath,
  certifiedTabPath,
} from '@/lib/certified-nav';
import { STATEMENT_TONES, statementErrorKey, statementPayable } from '@/lib/certified-view';
import { can } from '@/lib/membership';
import { partnerStatement } from '@/lib/server/certified';
import { stripePublishableKey } from '@/lib/server/env';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('certified');
  return { title: t('statement.title') };
}

export default async function PartnerStatementPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; statementId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, statementId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, CERTIFIED_PERMISSION)) {
    return <PermissionRequired permission={CERTIFIED_PERMISSION} />;
  }

  const [t, tAll, format, locale, read] = await Promise.all([
    getTranslations('certified'),
    getTranslations(),
    getFormatter(),
    getLocale(),
    partnerStatement(businessId, statementId),
  ]);
  if (!read.ok && read.reason === 'not_found') notFound();

  const top = (
    <>
      <CertifiedHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="statements"
        done={query['done']}
      />
      <p className="text-sm">
        <Link
          href={certifiedTabPath(businessId, 'statements') as Route}
          prefetch={false}
          className="text-link underline underline-offset-2"
        >
          {t('statement.back')}
        </Link>
      </p>
    </>
  );
  if (!read.ok) {
    return (
      <div className="flex flex-col gap-6">
        {top}
        <ReadNotice reason={read.reason} />
      </div>
    );
  }

  const statement = read.data;
  const money = (minor: number): string => formatMoney(minor, statement.currency, locale);
  const errorKey = statementErrorKey(statement.lastError);
  const day = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });

  return (
    <div className="flex flex-col gap-6">
      {top}
      <Panel title={t('statement.heading', { month: statement.month })}>
        <div className="flex flex-col gap-4">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Badge
              size="sm"
              tone={STATEMENT_TONES[statement.status]}
              data-testid="statement-status"
              data-status={statement.status}
            >
              {t(`statementStatuses.${statement.status}`)}
            </Badge>
            <span className="text-foreground-muted">
              {t('statement.attempts', { count: statement.attempts })}
            </span>
            {statement.paidAt === null ? null : (
              <span className="text-foreground-muted">
                {t('statement.paidOn', { date: day(statement.paidAt) })}
              </span>
            )}
          </p>
          {errorKey === undefined ? null : (
            <p className="text-sm text-danger" data-testid="statement-error">
              {tAll(errorKey, { code: statement.lastError ?? '' })}
            </p>
          )}
          <dl className="grid max-w-md gap-2 text-sm" data-testid="statement-arithmetic">
            <Figure label={t('statement.membership')} value={money(statement.membershipMinor)} />
            <Figure label={t('statement.commission')} value={money(statement.commissionMinor)} />
            <Figure
              label={t('statement.creditBrought')}
              value={money(statement.creditBroughtMinor)}
            />
            <Figure
              label={t('statement.charged')}
              value={money(statement.amountMinor)}
              testId="statement-amount"
              strong
            />
            <Figure
              label={t('statement.creditCarried')}
              value={money(statement.creditCarriedMinor)}
            />
          </dl>
          {statementPayable(statement.status) ? (
            <StatementPay
              businessId={businessId}
              statement={statement}
              csrfField={<CsrfField />}
              publishableKey={stripePublishableKey()}
              donePath={`${certifiedStatementPath(businessId, statement.id)}?done=paid`}
              locale={locale}
            />
          ) : null}
        </div>
      </Panel>

      <Panel title={t('statement.lines')} description={t('statement.linesHint')}>
        <DataTable
          caption={t('statement.lines')}
          empty={t('statement.noLines')}
          columns={[
            { key: 'when', header: t('job.when') },
            { key: 'cause', header: t('job.cause') },
            { key: 'amount', header: t('job.amount'), numeric: true },
            { key: 'job', header: '' },
          ]}
          rows={statement.lines.map((line, index) => ({
            key: `${line.jobId}-${index}`,
            cells: {
              when: day(line.createdAt),
              cause: t(`causes.${line.cause}`),
              amount: `${line.kind === 'clawback' ? '−' : ''}${money(line.amountMinor)}`,
              job: (
                <Link
                  href={certifiedJobPath(businessId, line.jobId) as Route}
                  prefetch={false}
                  className="text-link underline underline-offset-2"
                  data-testid={`statement-line-job-${line.jobId}`}
                >
                  {t('statement.openJob')}
                </Link>
              ),
            },
          }))}
        />
      </Panel>
    </div>
  );
}

function Figure({
  label,
  value,
  testId,
  strong = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly testId?: string;
  readonly strong?: boolean;
}): React.JSX.Element {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-foreground-muted">{label}</dt>
      <dd className={strong ? 'font-medium tabular-nums' : 'tabular-nums'} data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}
