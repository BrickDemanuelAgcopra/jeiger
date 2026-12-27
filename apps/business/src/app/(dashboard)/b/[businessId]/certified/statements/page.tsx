/**
 * Who pays this business's Certified Partner Program statements, and the
 * statements themselves (TASK-106g · `MON-3`; feature map §39 "pay monthly
 * membership"; ADR-163).
 *
 * One statement per certification, calendar month and currency: the month's
 * membership in advance, earlier months' commission entries in arrears, and
 * any credit carried. The billing member's **default saved card** is charged
 * by the hourly run — the card itself is managed on Billing, linked rather
 * than duplicated. A `failed` statement makes its certification `past_due`
 * (no badge, no new referrals) until it is paid by hand on its own page.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { becomePartnerBillingMember } from '@/actions/certified.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { CertifiedHeader } from '@/components/certified/certified-header';
import { CsrfField } from '@/components/csrf-field';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import {
  CERTIFIED_PERMISSION,
  certifiedStatementPath,
  certifiedTabPath,
} from '@/lib/certified-nav';
import { STATEMENT_TONES, cursorOf } from '@/lib/certified-view';
import { can } from '@/lib/membership';
import { businessPath } from '@/lib/routes';
import { certifications, partnerBilling, partnerStatements } from '@/lib/server/certified';
import { membership, viewerId } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('certified');
  return { title: t('tabs.statements') };
}

export default async function PartnerStatementsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, CERTIFIED_PERMISSION)) {
    return <PermissionRequired permission={CERTIFIED_PERMISSION} />;
  }

  const after = cursorOf(query['after']);
  const [t, locale, payer, page, held, me] = await Promise.all([
    getTranslations('certified'),
    getLocale(),
    partnerBilling(businessId),
    partnerStatements(businessId, after),
    certifications(businessId),
    viewerId(),
  ]);
  const programNames = new Map(
    (held.ok ? held.data : []).map((c) => [c.id, c.programName] as const),
  );
  const listPath = certifiedTabPath(businessId, 'statements');

  return (
    <div className="flex flex-col gap-6">
      <CertifiedHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="statements"
        done={query['done']}
      />

      <Panel title={t('payer.heading')} description={t('payer.hint')}>
        {!payer.ok ? (
          <ReadNotice reason={payer.reason} />
        ) : (
          <div className="flex flex-col gap-4">
            <dl className="grid gap-3 text-sm sm:grid-cols-2" data-testid="partner-payer">
              <div>
                <dt className="text-foreground-muted">{t('payer.who')}</dt>
                <dd data-testid="partner-payer-who">
                  {payer.data.billingUserId === null
                    ? t('payer.nobody')
                    : payer.data.billingUserId === me
                      ? t('payer.you')
                      : t('payer.someone')}
                </dd>
              </div>
              <div>
                <dt className="text-foreground-muted">{t('payer.card')}</dt>
                <dd>
                  {payer.data.hasPaymentMethod ? t('payer.hasCard') : t('payer.noCard')}{' '}
                  <Link
                    href={businessPath(businessId, 'billing') as Route}
                    prefetch={false}
                    className="text-link underline underline-offset-2"
                  >
                    {t('payer.cardLink')}
                  </Link>
                </dd>
              </div>
            </dl>
            {payer.data.billingUserId === me ? null : (
              <ActionForm
                action={becomePartnerBillingMember}
                csrfField={<CsrfField />}
                hidden={{ businessId }}
                label={t('payer.become')}
              >
                <p className="text-sm text-foreground-muted">{t('payer.becomeHint')}</p>
                <Submit size="sm" data-testid="partner-become-payer">
                  {t('payer.become')}
                </Submit>
              </ActionForm>
            )}
          </div>
        )}
      </Panel>

      <Panel title={t('statements.heading')} description={t('statements.hint')}>
        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : (
          <div className="flex flex-col gap-4">
            <DataTable
              caption={t('statements.heading')}
              empty={t('statements.empty')}
              columns={[
                { key: 'month', header: t('statements.month'), mono: true },
                { key: 'program', header: t('statements.program') },
                { key: 'status', header: t('statements.status') },
                { key: 'amount', header: t('statements.amount'), numeric: true },
                { key: 'open', header: '' },
              ]}
              rows={page.data.items.map((statement) => ({
                key: statement.id,
                cells: {
                  month: statement.month,
                  program: programNames.get(statement.certificationId) ?? '—',
                  status: (
                    <Badge
                      size="sm"
                      tone={STATEMENT_TONES[statement.status]}
                      data-testid={`statement-status-${statement.id}`}
                      data-status={statement.status}
                    >
                      {t(`statementStatuses.${statement.status}`)}
                    </Badge>
                  ),
                  amount: formatMoney(statement.amountMinor, statement.currency, locale),
                  open: (
                    <Link
                      href={certifiedStatementPath(businessId, statement.id) as Route}
                      prefetch={false}
                      className="text-link underline underline-offset-2"
                      data-testid={`statement-link-${statement.id}`}
                    >
                      {statement.status === 'failed' ? t('statements.pay') : t('statements.open')}
                    </Link>
                  ),
                },
              }))}
            />
            <nav aria-label={t('statements.pages')} className="flex flex-wrap gap-4 text-sm">
              {after === undefined ? null : (
                <Link href={listPath as Route} prefetch={false} className="text-link underline">
                  {t('firstPage')}
                </Link>
              )}
              {page.data.nextAfter === null ? null : (
                <Link
                  href={`${listPath}?after=${page.data.nextAfter}` as Route}
                  prefetch={false}
                  className="text-link underline"
                >
                  {t('nextPage')}
                </Link>
              )}
            </nav>
          </div>
        )}
      </Panel>
    </div>
  );
}
