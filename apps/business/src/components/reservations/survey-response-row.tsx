/**
 * One survey, beside the booking it came from (P85f · `REV-3`; PRD §12 q626).
 *
 * ## The guest is named, and that is a decision somebody made
 *
 * q626 settled it: the row carries the reservation's code, date, party size
 * and the guest's name — all of which the venue already holds and used to seat
 * the party. Dropping the name would be theatre while the same row names the
 * booking, and it would take with it the one thing that makes a complaint
 * actionable ("table 6, Saturday, the risotto"). Whether an anonymous mode
 * should be offered at all is open, and it is recorded rather than invented
 * here.
 *
 * ## A survey nobody answered is still a row
 *
 * The list is every survey **sent**, not every survey answered, because "we
 * texted forty people and nine replied" is the figure a venue needs and a list
 * that quietly dropped the thirty-one would hide it. An unanswered row carries
 * its status and no ratings, which is what it is.
 */

import type { BusinessSurveyResponse, SurveyAspect } from '@jeiger/contracts';

export interface SurveyRowCopy {
  readonly partySize: string;
  readonly status: string;
  readonly noComment: string;
  readonly noAnswers: string;
  /** Already translated, or `null` when no model scored this one. */
  readonly sentiment: string | null;
  readonly nps: string;
  readonly aspectLabels: Readonly<Record<SurveyAspect, string>>;
}

export function SurveyResponseRow({
  response,
  copy,
  visitedLabel,
}: {
  readonly response: BusinessSurveyResponse;
  readonly copy: SurveyRowCopy;
  /** Already formatted in the venue's own timezone by the page. */
  readonly visitedLabel: string;
}): React.JSX.Element {
  const ratings = Object.entries(response.ratings) as readonly [SurveyAspect, number][];

  return (
    <article className="flex flex-col gap-2 py-3" data-testid="survey-response">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-sm font-medium">{response.reservationCode}</span>
        {response.guestName === null ? null : <span className="text-sm">{response.guestName}</span>}
        <span className="text-xs text-foreground-muted">{visitedLabel}</span>
        <span className="text-xs text-foreground-muted">{copy.partySize}</span>
        <span className="text-xs text-foreground-subtle">{copy.status}</span>
        {copy.sentiment === null ? null : (
          <span className="text-xs text-foreground-muted">{copy.sentiment}</span>
        )}
      </div>

      {ratings.length === 0 && response.nps === null ? (
        <p className="text-xs text-foreground-subtle">{copy.noAnswers}</p>
      ) : (
        <dl className="flex flex-wrap gap-x-4 gap-y-1">
          {ratings.map(([aspect, value]) => (
            <div key={aspect} className="flex gap-1.5">
              <dt className="text-xs text-foreground-muted">{copy.aspectLabels[aspect]}</dt>
              <dd className="text-xs tabular-nums">{value}</dd>
            </div>
          ))}
          {response.nps === null ? null : (
            <div className="flex gap-1.5">
              <dt className="text-xs text-foreground-muted">{copy.nps}</dt>
              <dd className="text-xs tabular-nums">{response.nps}</dd>
            </div>
          )}
        </dl>
      )}

      {response.answers.length === 0 ? null : (
        <ul className="flex flex-col gap-0.5">
          {response.answers.map((answer) => (
            <li key={answer.questionId} className="text-xs text-foreground-muted">
              {String(answer.value)}
            </li>
          ))}
        </ul>
      )}

      {response.comment === null ? (
        <p className="text-xs text-foreground-subtle">{copy.noComment}</p>
      ) : (
        // A guest's own words, through React and therefore escaped.
        <p className="text-sm whitespace-pre-line">{response.comment}</p>
      )}
    </article>
  );
}
