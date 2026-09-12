/**
 * Opening hours, dated overrides and closures (`BIZ-1`, feature map §7).
 *
 * ## What the page shows and what it does not
 *
 * `GET /businesses/:id/hours` returns the weekly grid, the business's own
 * dated rows, the rows an adopted holiday template contributes, the **approved**
 * closures, the zone and the resolved open state. The holiday rows are read
 * only here: the template is an administrator's, and a business adopts one
 * rather than editing it — which is the whole point of a template.
 *
 * `GET /businesses/:id/closures` is a separate read because it returns the
 * *workflow*: requested, approved, rejected and reopened, with who asked and
 * who decided. The schedule carries only the approved ones, because that is all
 * the engine needs.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import {
  ClosureList,
  ClosureRequestForm,
  SpecialHoursForm,
  SpecialHoursList,
} from '@/components/hours/closure-forms';
import { WeeklyHoursEditor } from '@/components/hours/hours-editor';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { closures, schedule } from '@/lib/server/business';
import { membership } from '@/lib/server/memberships';
import type { WeeklyHoursForm } from '@/lib/hours-form';

const EDIT = 'permission.business.edit';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('hours');
  return { title: t('title') };
}

export default async function HoursPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('hours')]);
  if (mine === undefined) notFound();
  if (!can(mine, EDIT)) return <PermissionRequired permission={EDIT} />;

  const [hours, closureRows] = await Promise.all([schedule(businessId), closures(businessId)]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('weekly')}>
        {hours.ok ? (
          <WeeklyHoursEditor
            businessId={businessId}
            weekly={hours.data.weekly as WeeklyHoursForm}
            timezone={hours.data.timezone}
            csrfField={<CsrfField />}
          />
        ) : (
          <ReadNotice reason={hours.reason} />
        )}
      </Panel>

      <Panel title={t('special')}>
        <div className="space-y-4">
          <SpecialHoursForm businessId={businessId} csrfField={<CsrfField />} />
          {hours.ok ? (
            <SpecialHoursList
              businessId={businessId}
              rows={hours.data.special}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={hours.reason} />
          )}
        </div>
      </Panel>

      <Panel title={t('holidayTemplate')}>
        {/*
         * Read-only. The dates come from a template an administrator maintains;
         * a business adopts one rather than editing it, which is what makes a
         * template a template. `PUT /hours/holiday-template` adopts by id, and
         * there is no route that lists the templates on offer — recorded in
         * PRD §12 rather than guessed at with a text box for a uuid.
         */}
        {hours.ok && hours.data.holidays.length > 0 ? (
          <ul className="space-y-1 text-sm">
            {hours.data.holidays.map((row) => (
              <li key={row.date} className="font-mono">
                {row.date}
                {row.closed ? ` — ${t('closedAllDay')}` : ''}
                {row.label === null ? '' : ` — ${row.label}`}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyNotice>{t('holidayTemplateNone')}</EmptyNotice>
        )}
      </Panel>

      <Panel title={t('closures')}>
        <div className="space-y-4">
          <ClosureRequestForm businessId={businessId} csrfField={<CsrfField />} />
          {closureRows.ok ? (
            <ClosureList
              businessId={businessId}
              rows={closureRows.data}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={closureRows.reason} />
          )}
        </div>
      </Panel>
    </>
  );
}
