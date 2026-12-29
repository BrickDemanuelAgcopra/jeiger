/**
 * The AI Receptionist's settings (P99c · `AIP-1`; feature map §23 "Enable &
 * configure"; the API is P99a's, ADR-133): whether it answers, its dedicated
 * number, and what it says.
 *
 * Three panels over three reads — the settings, the number (inside the
 * settings answer) and the catalogue the form is drawn from. The form is drawn
 * whatever the plan says and the save answers (P81b); switching off is its own
 * control because it is never gated. A number is offered only when a provider
 * could sell one (`numbersAvailable`, the adapter the purchase would ask) —
 * otherwise the page says why rather than drawing a button that always 503s.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import {
  GetNumberForm,
  ReceptionistSettingsForm,
  ReleaseNumberForm,
  SwitchOffForm,
} from '@/components/receptionist/receptionist-forms';
import { ReceptionistTabs } from '@/components/receptionist/receptionist-tabs';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { RECEPTIONIST_PERMISSION } from '@/lib/receptionist';
import { membership } from '@/lib/server/memberships';
import {
  receptionistCatalogue,
  receptionistMinutes,
  receptionistSettings,
} from '@/lib/server/receptionist';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('receptionist');
  return { title: t('title') };
}

export default async function ReceptionistSettingsPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t, format] = await Promise.all([
    params,
    getTranslations('receptionist'),
    getFormatter(),
  ]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, RECEPTIONIST_PERMISSION)) {
    return <PermissionRequired permission={RECEPTIONIST_PERMISSION} />;
  }

  const [current, catalogue, minutes] = await Promise.all([
    receptionistSettings(businessId),
    receptionistCatalogue(businessId),
    // TASK-334: an unreadable count draws nothing; it never hides the settings.
    receptionistMinutes(businessId),
  ]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <ReceptionistTabs businessId={businessId} active="" />

      {!minutes.ok || !minutes.data.metered ? null : minutes.data.over ? (
        <p
          role="alert"
          data-testid="receptionist-minutes-over"
          className="mb-4 rounded-md border border-danger px-3 py-2 text-sm text-danger"
        >
          {minutes.data.resetsAt === null
            ? t('minutes.over')
            : t('minutes.overUntil', {
                date: format.dateTime(new Date(minutes.data.resetsAt), 'stamp'),
              })}
        </p>
      ) : (
        <p data-testid="receptionist-minutes" className="mb-4 text-sm text-foreground-muted">
          {t('minutes.left', {
            remaining: minutes.data.remaining ?? 0,
            limit: minutes.data.limit ?? 0,
          })}
        </p>
      )}

      {!current.ok ? (
        <Panel title={t('status.title')}>
          <ReadNotice reason={current.reason} />
        </Panel>
      ) : (
        <>
          <Panel title={t('status.title')} description={t('status.hint')}>
            <div className="flex flex-wrap items-center gap-3" data-testid="receptionist-status">
              <Badge
                size="sm"
                tone={current.data.settings.enabled ? 'success' : 'neutral'}
                data-state={current.data.settings.enabled ? 'on' : 'off'}
              >
                {current.data.settings.enabled ? t('status.on') : t('status.off')}
              </Badge>
              <p className="text-sm">
                {current.data.settings.enabled
                  ? t(`status.mode.${current.data.settings.mode}`)
                  : t('status.offHint')}
              </p>
            </div>
            {current.data.settings.enabled ? (
              <div className="mt-4">
                <SwitchOffForm businessId={businessId} csrfField={<CsrfField />} />
              </div>
            ) : null}
          </Panel>

          <Panel title={t('number.title')} description={t('number.hint')}>
            {current.data.number !== null ? (
              <div className="space-y-3">
                <p className="text-lg font-medium" data-testid="receptionist-number">
                  {current.data.number.number}
                </p>
                <p className="text-sm text-foreground-muted">
                  {t('number.since', {
                    when: format.dateTime(new Date(current.data.number.provisionedAt), {
                      dateStyle: 'medium',
                    }),
                  })}
                </p>
                <ReleaseNumberForm
                  businessId={businessId}
                  number={current.data.number.number}
                  csrfField={<CsrfField />}
                />
                <p className="text-xs text-foreground-muted">{t('number.releaseHint')}</p>
              </div>
            ) : catalogue.ok && !catalogue.data.numbersAvailable ? (
              <p className="text-sm" data-testid="receptionist-number-unavailable">
                {t('number.unavailable')}
              </p>
            ) : (
              <div className="space-y-2">
                <p className="text-sm">{t('number.none')}</p>
                <GetNumberForm businessId={businessId} csrfField={<CsrfField />} />
              </div>
            )}
          </Panel>

          <Panel title={t('settings.title')} description={t('settings.hint')}>
            {catalogue.ok ? (
              <ReceptionistSettingsForm
                businessId={businessId}
                settings={current.data.settings}
                catalogue={catalogue.data}
                csrfField={<CsrfField />}
              />
            ) : (
              <ReadNotice reason={catalogue.reason} />
            )}
          </Panel>
        </>
      )}
    </>
  );
}
