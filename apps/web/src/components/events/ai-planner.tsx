'use client';

/**
 * `AI-1` · feature map §33 — the AI event planner (P84a's route, drawn here by
 * P84e).
 *
 * One ask produces three suggestions: a bookable venue, Theme products and a
 * legal cost split. Each is picked **by tag** from candidates the API offered
 * — the venue index and the masonry's own product pool — so a suggestion is
 * always a row that exists; anything the model named that was not offered is
 * dropped before it leaves the server (ADR-096 §4).
 *
 * ## It suggests, and this component applies nothing
 *
 * There is no "apply this plan" (ADR-096 §6, PRD §12 q587). The organizer
 * carries each section into the Venue, Theme and Cost sharing forms on the
 * same page, each of which keeps its own row lock, its own `can()` check and
 * its own refusal; a button here that wrote through three modules would be a
 * second path into all three rules, and the first thing to go wrong would be a
 * venue bound with no `assertMayBookVenue` behind it. So every section ends in
 * a link to the form that owns it.
 *
 * ## Why the whole panel can refuse
 *
 * The route is gated on `event.ai_generate`, which §29 sells as a **quota** —
 * the guard spends a generation before the model is asked, and only a throw
 * hands it back. So there is no "no plan available" answer to render: there is
 * a plan, or there is one 503 with one sentence.
 */

import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import type { EventPlanSuggestion } from '@jeiger/contracts';

import { suggestEventPlan } from '@/actions/event.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

export function AiPlanner({
  csrf,
  eventId,
  /**
   * Who each party is, by the name the cost-sharing table below already uses —
   * a lookup rather than a formatter, because a function prop does not cross
   * the server/client boundary (P81b). Absent for an event with no cost share,
   * which is also the signal that there is no split to render.
   */
  partyNames,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly partyNames: Readonly<Record<string, string>> | null;
}): React.JSX.Element {
  const t = useTranslations('events.plan');
  const {
    result,
    pending,
    formProps: formActionForm,
  } = useKeptForm(suggestEventPlan, { resetOnSuccess: true });
  const plan: EventPlanSuggestion | undefined = result?.ok === true ? result.data : undefined;

  return (
    <div className="flex flex-col gap-4">
      <form {...formActionForm} className="flex flex-col gap-2">
        <CsrfField token={csrf} />
        <input type="hidden" name="eventId" value={eventId} />
        {/*
          Optional, and said so in the label: the event's own date, party size
          and topics are the input, and this box is only for what they do not
          say ("somewhere quiet", "vegetarian").
        */}
        <Input label={t('prompt')} name="prompt" maxLength={2_000} />
        <FormError result={result} />
        <Button type="submit" variant="secondary" loading={pending} className="self-start">
          {t('button')}
        </Button>
      </form>

      {plan === undefined ? null : (
        <div data-testid="ai-plan" className="flex flex-col gap-4">
          {/*
            Said once, above the sections: nothing below has been saved. A
            reader who assumed otherwise would leave the page believing their
            event had a venue.
          */}
          <p className="type-caption text-foreground-subtle">{t('nothingSaved')}</p>

          {plan.venue === null ? null : (
            <section aria-labelledby="plan-venue-heading" className="flex flex-col gap-1">
              <h3 id="plan-venue-heading" className="type-label text-foreground-subtle">
                {t('venueHeading')}
              </h3>
              <p className="text-sm">
                <span className="font-medium">{plan.venue.name}</span>
                <span className="text-foreground-muted"> — {plan.venue.why}</span>
              </p>
              <a href="#venue" className="text-sm underline underline-offset-4">
                {t('chooseVenue')}
              </a>
            </section>
          )}

          {plan.products.length === 0 ? null : (
            <section aria-labelledby="plan-theme-heading" className="flex flex-col gap-1">
              <h3 id="plan-theme-heading" className="type-label text-foreground-subtle">
                {t('themeHeading')}
              </h3>
              <ul className="flex flex-col gap-1 text-sm">
                {plan.products.map((product) => (
                  <li key={product.productId}>
                    <span className="font-medium">{product.name}</span>
                    <span className="text-foreground-muted"> — {product.why}</span>
                  </li>
                ))}
              </ul>
              <a href="#theme" className="text-sm underline underline-offset-4">
                {t('chooseTheme')}
              </a>
            </section>
          )}

          {plan.split === null || partyNames === null ? null : (
            <section aria-labelledby="plan-split-heading" className="flex flex-col gap-1">
              <h3 id="plan-split-heading" className="type-label text-foreground-subtle">
                {t('splitHeading')}
              </h3>
              {/*
                The percentages are the model's, checked server-side with the
                cost-share form's own `previewCustomShareErrors` and never
                rounded to the nearest legal step — a 33/67 quietly becoming
                30/70 would be a different answer offered under its name
                (ADR-096 §5).
              */}
              <ul className="flex flex-col gap-0.5 text-sm">
                {plan.split.shares.map((share) => (
                  <li key={share.party} className="flex justify-between gap-3">
                    <span>{partyNames[share.party] ?? share.party}</span>
                    <span className="type-mono">{`${share.pct}%`}</span>
                  </li>
                ))}
              </ul>
              <p className="text-sm text-foreground-muted">{plan.split.why}</p>
              <a href="#cost-share" className="text-sm underline underline-offset-4">
                {t('chooseSplit')}
              </a>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
