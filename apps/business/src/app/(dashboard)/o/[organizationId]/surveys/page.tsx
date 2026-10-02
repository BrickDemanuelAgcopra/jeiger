/**
 * An organization's guest surveys across its locations — §27 row 1's
 * "multi-location … surveys" (P101h · `ADS-3` over P101b's
 * `GET /organizations/:id/surveys/summary`).
 *
 * `permission.reservation.manage` **at the organization**, the key the survey
 * reads ask at a listing. Two panels:
 *
 * - **All locations** — every available location's answers counted together
 *   under `organizationSurveyTemplate`: every aspect any market asks and the
 *   NPS, and **no custom questions**, because two markets' "question 1" need
 *   not be one question.
 * - **Each location** — its own figures under its own market's template, or a
 *   sentence where surveys are switched off there (`available: false`).
 *
 * There is no cross-location paragraph (q969), and no verb on the page:
 * reading figures changes nothing.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { gateOrganization } from '@/components/organizations/organization-gate';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { SurveyFigures, surveyFiguresCopy } from '@/components/reservations/survey-figures';
import { ORGANIZATION_SURVEYS } from '@/lib/organization-nav';
import { organizationSurveysOf } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.surveys');
  return { title: t('title') };
}

export default async function OrganizationSurveysPage({
  params,
}: {
  readonly params: Promise<{ organizationId: string }>;
}): Promise<React.JSX.Element> {
  const { organizationId } = await params;
  const gate = await gateOrganization(organizationId, ORGANIZATION_SURVEYS);
  if (!gate.ok) return gate.page;

  const [t, dashboard] = await Promise.all([
    getTranslations('organizations.surveys'),
    organizationSurveysOf(organizationId),
  ]);

  if (!dashboard.ok) {
    return (
      <>
        <PageHeader title={t('title')} description={t('subtitle')} />
        <Panel title={t('allTitle')}>
          <ReadNotice reason={dashboard.reason} />
        </Panel>
      </>
    );
  }

  const { data } = dashboard;
  const [allCopy, locations] = await Promise.all([
    surveyFiguresCopy(data.figures.responses),
    Promise.all(
      data.locations.map(async (location) => ({
        location,
        copy:
          location.available && location.figures !== null
            ? await surveyFiguresCopy(location.figures.responses)
            : null,
      })),
    ),
  ]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel
        title={t('allTitle')}
        description={t('allHint', { days: data.windowDays, sent: data.sent })}
      >
        <div data-testid="organization-surveys-all">
          <SurveyFigures dashboard={data} copy={allCopy} />
        </div>
      </Panel>

      <Panel title={t('locationsTitle')} description={t('locationsHint')}>
        {locations.length === 0 ? (
          <EmptyNotice>{t('noLocations')}</EmptyNotice>
        ) : (
          <ul className="flex flex-col gap-6">
            {locations.map(({ location, copy }) => (
              <li
                key={location.businessId}
                className="flex flex-col gap-3 border-t border-border pt-4 first:border-t-0 first:pt-0"
                data-testid={`organization-survey-location-${location.businessId}`}
              >
                <h3 className="type-label">
                  {location.businessName ?? t('unnamed')}
                  {location.storeCode === null ? null : (
                    <span className="ml-2 font-mono text-xs text-foreground-muted">
                      {location.storeCode}
                    </span>
                  )}
                </h3>
                {location.figures === null || copy === null ? (
                  <p className="text-sm text-foreground-muted" data-testid="survey-location-off">
                    {t('off')}
                  </p>
                ) : (
                  <>
                    <p className="text-sm text-foreground-muted">
                      {t('sent', { sent: location.sent })}
                    </p>
                    <SurveyFigures dashboard={{ figures: location.figures }} copy={copy} />
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
