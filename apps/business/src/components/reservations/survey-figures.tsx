/**
 * The survey figures over `survey.summary_window_days` (P85f · `REV-3`).
 *
 * ## A dash is a fact, and a zero would be a lie
 *
 * `summariseSurveys` answers `null` for an average nobody has contributed to
 * and for an NPS with no scores in it, and `guest-surveys.ts` says why in as
 * many words: "no zeros standing in for 'nobody said'". A restaurant shown
 * `0.0 / 5` for the drinks because nobody rated the drinks is being told
 * something untrue about its bar. So every figure here is either a number
 * somebody's answers produced or a dash with a sentence beside it — the same
 * posture P85e took for a false-positive rate nobody has judged.
 *
 * ## A commentless answer is silent, not neutral
 *
 * `sentiment.unscored` counts the answers with nothing to read, and it is a
 * fourth column rather than being folded into `neutral`. Somebody who rated
 * four stars and wrote nothing has not expressed a neutral opinion; they have
 * expressed no opinion in words, and a model was never asked about them.
 *
 * Server-rendered: there is nothing interactive on this panel, and every label
 * arrives already translated so it needs no client boundary at all.
 */

import { getTranslations } from 'next-intl/server';
import type { BusinessSurveyDashboard, SurveyAspect } from '@jeiger/contracts';

export interface SurveyFiguresCopy {
  readonly noResponses: string;
  readonly notMeasured: string;
  readonly responses: string;
  readonly aspectsTitle: string;
  readonly npsTitle: string;
  readonly npsScore: string;
  readonly promoters: string;
  readonly passives: string;
  readonly detractors: string;
  readonly sentimentTitle: string;
  readonly positive: string;
  readonly neutral: string;
  readonly negative: string;
  readonly unscored: string;
  readonly questionsTitle: string;
  readonly aspectLabels: Readonly<Record<SurveyAspect, string>>;
}

/**
 * The panel's words, from `reservations.surveys` — one place, so a listing's
 * page and an organization's multi-location page (P101h) say the same thing.
 */
export async function surveyFiguresCopy(responses: number): Promise<SurveyFiguresCopy> {
  const t = await getTranslations('reservations');
  return {
    noResponses: t('surveys.noResponses'),
    notMeasured: t('surveys.notMeasured'),
    responses: t('surveys.responses', { count: responses }),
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
  };
}

export function SurveyFigures({
  dashboard,
  copy,
}: {
  /** Only the figures are drawn — a listing's dashboard, or one of an organization's rows. */
  readonly dashboard: Pick<BusinessSurveyDashboard, 'figures'>;
  readonly copy: SurveyFiguresCopy;
}): React.JSX.Element {
  const { figures } = dashboard;

  if (figures.responses === 0) {
    // Not an empty table: "nobody has answered yet" and "the figures could not
    // be read" have different remedies, and only one of them is waiting.
    return <output className="block text-sm text-foreground-muted">{copy.noResponses}</output>;
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-foreground-muted">{copy.responses}</p>

      <section className="flex flex-col gap-2">
        <h3 className="type-label">{copy.aspectsTitle}</h3>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {figures.aspects.map((stat) => (
            <div key={stat.aspect} className="flex flex-col gap-0.5">
              <dt className="text-xs text-foreground-muted">{copy.aspectLabels[stat.aspect]}</dt>
              <dd className="text-sm tabular-nums" data-testid={`survey-aspect-${stat.aspect}`}>
                {stat.average === null ? (
                  <span className="text-foreground-subtle">{copy.notMeasured}</span>
                ) : (
                  stat.average.toFixed(1)
                )}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="type-label">{copy.npsTitle}</h3>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Figure
            label={copy.npsScore}
            testId="survey-nps"
            value={figures.nps.score === null ? null : String(Math.round(figures.nps.score))}
            fallback={copy.notMeasured}
          />
          <Figure label={copy.promoters} value={String(figures.nps.promoters)} />
          <Figure label={copy.passives} value={String(figures.nps.passives)} />
          <Figure label={copy.detractors} value={String(figures.nps.detractors)} />
        </dl>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="type-label">{copy.sentimentTitle}</h3>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Figure label={copy.positive} value={String(figures.sentiment.positive)} />
          <Figure label={copy.neutral} value={String(figures.sentiment.neutral)} />
          <Figure label={copy.negative} value={String(figures.sentiment.negative)} />
          <Figure
            label={copy.unscored}
            value={String(figures.sentiment.unscored)}
            testId="survey-unscored"
          />
        </dl>
      </section>

      {figures.questions.length === 0 ? null : (
        <section className="flex flex-col gap-2">
          <h3 className="type-label">{copy.questionsTitle}</h3>
          <ul className="flex flex-col gap-2">
            {figures.questions.map((question) => (
              <li key={question.questionId} className="flex flex-col gap-0.5">
                <span className="text-sm">{question.prompt}</span>
                {question.kind === 'rating' ? (
                  <span className="text-xs tabular-nums text-foreground-muted">
                    {question.average === null ? copy.notMeasured : question.average.toFixed(1)}
                  </span>
                ) : (
                  <span className="text-xs text-foreground-muted">
                    {question.choices.length === 0
                      ? copy.notMeasured
                      : question.choices
                          .map((choice) => `${choice.choice} · ${choice.count}`)
                          .join('  ')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Figure({
  label,
  value,
  fallback,
  testId,
}: {
  readonly label: string;
  readonly value: string | null;
  readonly fallback?: string;
  readonly testId?: string;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-foreground-muted">{label}</dt>
      <dd
        className="text-sm tabular-nums"
        {...(testId === undefined ? {} : { 'data-testid': testId })}
      >
        {value === null ? <span className="text-foreground-subtle">{fallback ?? '—'}</span> : value}
      </dd>
    </div>
  );
}
