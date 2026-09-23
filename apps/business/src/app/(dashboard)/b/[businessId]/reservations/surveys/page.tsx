/**
 * Guest experience surveys (P85f · `REV-3`; feature map §16 row 8, §22).
 *
 * ## It reads, and that is the whole screen
 *
 * §16 row 8's Business column is **"View dashboard"** and nothing else, so
 * there is no control here: no template editor, no custom question, no queue
 * and no decision. Every decision a survey carries — whether to answer, what
 * to say, whether to say anything — belongs to the guest holding the link, and
 * a console that acted for them would be a transition with no honest actor
 * (P55's rule, applied here to a screen rather than to a section).
 *
 * The questions themselves are the `survey.template` config row, region-scoped
 * and edited in Central Settings; this page **explains** that rather than
 * restating it, and the explanation is read from the same `template` the API
 * sends so the two cannot drift.
 *
 * ## `null` is not `0`, and the screen never rounds one into the other
 *
 * `summariseSurveys` answers `null` averages and a `null` NPS before anybody
 * has answered, deliberately: a restaurant shown `0.0 / 5` is being told
 * something untrue. So an unmeasured figure is a dash and a sentence, never a
 * number — which is P85e's rule for a rate nobody has judged, one floor down.
 *
 * ## An absent written summary is a notice, not an empty panel
 *
 * `summary` is `null` until somebody registers a prompt at
 * `survey.summary_prompt_key`, and until a window has
 * `survey.summary_min_responses` in it. Those are two different reasons to
 * have no paragraph, and only one of them is anything a venue can change by
 * waiting — so the panel says which, and neither is drawn as a blank box.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';

import { EmptyNotice, PageHeader, Panel, ReadNotice, TableScroll } from '@/components/panel';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { SurveyFigures } from '@/components/reservations/survey-figures';
import { SurveyResponseRow } from '@/components/reservations/survey-response-row';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { businessDetail } from '@/lib/server/business';
import { membership } from '@/lib/server/memberships';
import { surveyDashboard, surveyResponses } from '@/lib/server/surveys';

const MANAGE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.surveys') };
}

export default async function SurveysPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t, format] = await Promise.all([
    params,
    getTranslations('reservations'),
    getFormatter(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [dashboard, list, detail] = await Promise.all([
    surveyDashboard(businessId),
    surveyResponses(businessId),
    businessDetail(businessId),
  ]);
  const zone = (detail.ok ? detail.data.timezone : null) ?? 'UTC';

  return (
    <>
      <PageHeader title={t('tabs.surveys')} description={t('surveys.subtitle')} />
      <ReservationTabs businessId={businessId} active="surveys" />

      <Panel
        title={t('surveys.figuresTitle')}
        description={
          dashboard.ok
            ? t('surveys.figuresHint', {
                days: dashboard.data.windowDays,
                sent: dashboard.data.sent,
              })
            : undefined
        }
      >
        {!dashboard.ok ? (
          <ReadNotice reason={dashboard.reason} />
        ) : (
          <SurveyFigures
            dashboard={dashboard.data}
            copy={{
              noResponses: t('surveys.noResponses'),
              notMeasured: t('surveys.notMeasured'),
              responses: t('surveys.responses', { count: dashboard.data.figures.responses }),
              aspectsTitle: t('surveys.aspectsTitle'),
              npsTitle: t('surveys.npsTitle'),
              npsScore: t('surveys.npsScore'),
              promoters: t('surveys.promoters'),
              passives: t('surveys.passives'),
              detractors: t('surveys.detractors'),
              sentimentTitle: t('surveys.sentimentTitle'),
              positive: t('surveys.positive'),
              neutral: t('surveys.neutral'),
              negative: t('surveys.negative'),
              unscored: t('surveys.unscored'),
              questionsTitle: t('surveys.questionsTitle'),
              aspectLabels: {
                food: t('surveys.aspects.food'),
                drinks: t('surveys.aspects.drinks'),
                service: t('surveys.aspects.service'),
                staff: t('surveys.aspects.staff'),
              },
            }}
          />
        )}
      </Panel>

      <Panel title={t('surveys.summaryTitle')}>
        {!dashboard.ok ? (
          <ReadNotice reason={dashboard.reason} />
        ) : dashboard.data.summary === null ? (
          /*
           * Two reasons, one of which a venue can do something about.
           *
           * Below the minimum sample there is simply not enough to write about
           * and more answers will fix it. Above it, a `null` paragraph means
           * nobody has registered a prompt at `survey.summary_prompt_key` —
           * which is a Super Admin's configuration decision, and saying
           * "no summary yet" for it would be misleading a venue into waiting
           * for something that is never coming.
           */
          <EmptyNotice>
            {dashboard.data.figures.responses === 0
              ? t('surveys.summaryNoResponses')
              : t('surveys.summaryUnconfigured')}
          </EmptyNotice>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-sm whitespace-pre-line">{dashboard.data.summary}</p>
            {dashboard.data.summaryComputedAt === null ? null : (
              <p className="text-xs text-foreground-muted">
                {t('surveys.summaryComputed', {
                  when: format.dateTime(new Date(dashboard.data.summaryComputedAt), {
                    timeZone: zone,
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }),
                })}
              </p>
            )}
          </div>
        )}
      </Panel>

      <Panel title={t('surveys.listTitle')} description={t('surveys.listHint')}>
        {!list.ok ? (
          <ReadNotice reason={list.reason} />
        ) : list.data.items.length === 0 ? (
          <EmptyNotice>{t('surveys.listEmpty')}</EmptyNotice>
        ) : (
          <TableScroll>
            <ul className="divide-y divide-border">
              {list.data.items.map((response) => (
                <li key={response.id}>
                  <SurveyResponseRow
                    response={response}
                    copy={{
                      partySize: t('surveys.partySize', { count: response.partySize }),
                      status: t(`surveys.status.${response.status}`),
                      noComment: t('surveys.noComment'),
                      noAnswers: t('surveys.rowNoAnswers'),
                      sentiment:
                        response.sentiment === null ? null : t(`surveys.${response.sentiment}`),
                      nps: t('surveys.npsShort'),
                      aspectLabels: {
                        food: t('surveys.aspects.food'),
                        drinks: t('surveys.aspects.drinks'),
                        service: t('surveys.aspects.service'),
                        staff: t('surveys.aspects.staff'),
                      },
                    }}
                    visitedLabel={format.dateTime(new Date(response.visitedAt), {
                      timeZone: zone,
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  />
                </li>
              ))}
            </ul>
          </TableScroll>
        )}
      </Panel>

      <Panel title={t('surveys.rulesTitle')}>
        {/*
          Explained, not editable — the P74 shape. The questions are the
          `survey.template` config row and a Super Admin owns it; this reads
          the same template the API sent, so the sentence cannot drift from
          what guests were actually asked.
        */}
        {!dashboard.ok ? (
          <ReadNotice reason={dashboard.reason} />
        ) : (
          <div className="flex flex-col gap-2 text-sm">
            <p>
              {t('surveys.rulesAspects', {
                aspects: dashboard.data.template.aspects
                  .map((aspect) => t(`surveys.aspects.${aspect}`))
                  .join(', '),
              })}
            </p>
            <p>
              {dashboard.data.template.askNps ? t('surveys.rulesNpsOn') : t('surveys.rulesNpsOff')}
            </p>
            <p>
              {t('surveys.rulesQuestions', { count: dashboard.data.template.questions.length })}
            </p>
            <p className="text-foreground-muted">{t('surveys.rulesWhere')}</p>
          </div>
        )}
      </Panel>
    </>
  );
}
