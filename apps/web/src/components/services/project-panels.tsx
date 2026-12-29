'use client';

/**
 * A project's controls once it exists (`SVC-1`, feature map §21 rows 2–3:
 * "send to one / multiple businesses (Nearby Jobs)", "compare quotes",
 * "hire, close/cancel, broadcast updates"; TASK-094c).
 *
 * ## Drawn from the tables the service asks
 *
 * Which of these panels exist is `serviceProjectActions(status)` and whether a
 * Hire button exists is `canHireServiceLead` — both derived in
 * `@jeiger/contracts` from the transition tables `ProjectService` asks under
 * the project's row lock (P81b's rule). A panel this file draws is one the
 * service would accept a moment ago; the refusal, if the row moved
 * underneath, is the API's.
 *
 * ## Each control is its own small form, and every write navigates
 *
 * A send, a hire, a close and a cancel all change what the page renders, so
 * each action `redirect()`s to the project page with a closed-list `?done=`
 * (P52). A `'use client'` file cannot declare a Server Action inline, so the
 * hire buttons share one `useActionState` across their small forms (P81b).
 */

import { startTransition, useActionState, useId } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { useTranslations } from 'next-intl';
import { Badge, Button, formatMoney } from '@jeiger/ui';
import type {
  ServiceDeliveryResult,
  ServiceProject,
  ServiceProjectLead,
  ServiceQuote,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  broadcastUpdate,
  cancelProject,
  closeProject,
  hireLead,
  sendProject,
} from '@/actions/services.actions';
import { CsrfField, errorFor } from '@/components/forms/form-parts';
import { ServiceRefusal } from '@/components/services/service-refusal';
import { refusedDeliveriesOf, type RefusedDelivery } from '@/lib/services-view';
import { glassPanel } from '@/lib/glass';

const FIELD =
  'rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** Dispatch from `onSubmit` in a transition, so a refusal does not empty the form (P88e). */
function submitWith(dispatch: (data: FormData) => void) {
  return (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(
      event.currentTarget,
      (event.nativeEvent as SubmitEvent).submitter as HTMLElement | null,
    );
    startTransition(() => dispatch(data));
  };
}

/* ------------------------------------------------------------------- send */

export interface SendCandidate {
  readonly businessId: string;
  readonly name: string;
  /**
   * TASK-321 · a suggested business is offered unticked — the person chooses —
   * with how far it is and how it answers; the business the request started
   * from is ticked. Absent: ticked, as before.
   */
  readonly suggested?: { readonly detail: string; readonly sponsored?: boolean } | undefined;
}

/**
 * Send the request to the businesses offered here, and optionally let
 * businesses nearby find it. A refused business is drawn beside its reason —
 * from the redirect's `?refused=` when others were delivered, or from the
 * refusal itself when none could take it.
 */
export function SendPanel({
  csrf,
  project,
  candidates,
  refusedFromUrl,
  names,
  compact = false,
}: {
  /** Inside a list of projects: no heading of its own, the project names it. */
  readonly compact?: boolean;
  readonly csrf: string;
  readonly project: ServiceProject;
  readonly candidates: readonly SendCandidate[];
  readonly refusedFromUrl: readonly RefusedDelivery[];
  /** Business names by id, for the refusals. */
  readonly names: Readonly<Record<string, string>>;
}): React.JSX.Element {
  const t = useTranslations('services.project.send');
  const tDelivery = useTranslations('services.delivery');
  const [result, dispatch, pending] = useActionState<
    ActionResult<ServiceDeliveryResult> | undefined,
    FormData
  >(sendProject, IDLE);
  const refused =
    result?.ok === false && result.details?.['refused'] !== undefined
      ? refusedDeliveriesOf(result.details['refused'])
      : refusedFromUrl;
  const headingId = useId();
  const nearbyHintId = useId();

  return (
    <section
      {...(compact ? { 'aria-label': t('heading') } : { 'aria-labelledby': headingId })}
      className="flex flex-col gap-3"
    >
      {compact ? null : (
        <h2 id={headingId} className="type-h3">
          {project.status === 'draft' ? t('heading') : t('headingMore')}
        </h2>
      )}
      <form
        action={dispatch}
        onSubmit={submitWith(dispatch)}
        className="flex flex-col gap-3"
        data-testid="send-form"
      >
        <CsrfField token={csrf} />
        <input type="hidden" name="projectId" value={project.id} />
        {candidates.length === 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="send-no-business">
            {t('noBusiness')}
          </p>
        ) : (
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm font-medium">{t('businesses')}</legend>
            {candidates.map((candidate) => (
              <label key={candidate.businessId} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="businessId"
                  value={candidate.businessId}
                  defaultChecked={candidate.suggested === undefined}
                  data-testid={candidate.suggested === undefined ? 'send-business' : 'send-match'}
                  data-sponsored={candidate.suggested?.sponsored === true ? 'true' : undefined}
                />
                <span>
                  {candidate.name}
                  {candidate.suggested === undefined ? null : (
                    <span className="block text-xs text-foreground-muted">
                      {candidate.suggested.detail}
                    </span>
                  )}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            name="nearbyOptIn"
            defaultChecked={project.nearbyOptIn}
            className="mt-1"
            aria-describedby={nearbyHintId}
            data-testid="send-nearby"
          />
          <span>
            {t('nearby')}
            <span id={nearbyHintId} className="block text-xs text-foreground-muted">
              {t('nearbyHint')}
            </span>
          </span>
        </label>
        <ServiceRefusal result={result} />
        <Button type="submit" loading={pending} className="self-start" data-testid="send-submit">
          {pending ? t('sending') : t('send')}
        </Button>
      </form>
      {refused.length === 0 ? null : (
        <div aria-live="polite" data-testid="send-refused">
          <p className="text-sm font-medium">{t('refusedHeading')}</p>
          <ul className="list-disc pl-5 text-sm">
            {refused.map((entry) => (
              <li
                key={entry.businessId}
                data-testid="send-refused-business"
                data-reason={entry.reason}
              >
                {names[entry.businessId] ?? t('unknownBusiness')} — {tDelivery(entry.reason)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/* ----------------------------------------------------------------- quotes */

export interface ComparedQuote {
  readonly rank: number;
  readonly lead: ServiceProjectLead;
  readonly expired: boolean;
  readonly badges: readonly string[];
  readonly canHire: boolean;
  /** Where Book an appointment goes for this business, when it has a listing page. */
  readonly bookHref: string | undefined;
}

/** A quote's price as a sentence: fixed, a range, a rate, or "priced on site". */
export function QuotePrice({
  quote,
  locale,
}: {
  readonly quote: ServiceQuote;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('services.project.quotes.price');
  const money = (minor: number | null): string =>
    minor === null || quote.currency === null ? '' : formatMoney(minor, quote.currency, locale);
  switch (quote.priceType) {
    case 'fixed':
      return <>{t('fixed', { amount: money(quote.amountMinor) })}</>;
    case 'range':
      return (
        <>{t('range', { amount: money(quote.amountMinor), max: money(quote.maxAmountMinor) })}</>
      );
    case 'hourly':
      return <>{t('hourly', { amount: money(quote.amountMinor) })}</>;
    case 'on_site':
      return <>{t('onSite')}</>;
  }
}

/**
 * The ranked comparison `GET …/quotes` answered — the API's order and its
 * badges, never re-ranked here. Each row carries the business's message, its
 * thread, Hire where `canHireServiceLead` allows it, and Book.
 */
export function QuoteComparison({
  csrf,
  projectId,
  quotes,
  locale,
}: {
  readonly csrf: string;
  readonly projectId: string;
  readonly quotes: readonly ComparedQuote[];
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('services.project.quotes');
  const [result, dispatch, pending] = useActionState<
    ActionResult<ServiceProject> | undefined,
    FormData
  >(hireLead, IDLE);
  const date = (iso: string): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
      new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso),
    );

  return (
    <section aria-labelledby="project-quotes" className="flex flex-col gap-3">
      <h2 id="project-quotes" className="type-h3">
        {t('heading')}
      </h2>
      {quotes.length === 0 ? (
        <p className={glassPanel('text-sm text-foreground-muted p-4')} data-testid="quotes-none">
          {t('none')}
        </p>
      ) : (
        <ol className="flex flex-col gap-3" data-testid="quote-list">
          {quotes.map((entry) => {
            const quote = entry.lead.quote;
            const name = entry.lead.businessName ?? t('unknownBusiness');
            return (
              <li
                key={entry.lead.id}
                className={glassPanel('flex flex-col gap-2 p-4')}
                data-testid="quote"
                data-lead={entry.lead.id}
                data-rank={entry.rank}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    {t('rank', { rank: entry.rank })} {name}
                  </span>
                  {entry.badges.map((badge) => (
                    <Badge key={badge} data-testid="quote-badge" data-badge={badge}>
                      {t(`badges.${badge}`)}
                    </Badge>
                  ))}
                  {entry.expired ? <Badge tone="warning">{t('expired')}</Badge> : null}
                </div>
                {quote === null ? null : (
                  <>
                    <p className="text-lg tabular-nums" data-testid="quote-price">
                      <QuotePrice quote={quote} locale={locale} />
                    </p>
                    <p className="text-sm whitespace-pre-line">{quote.message}</p>
                    <p className="text-xs text-foreground-muted">
                      {quote.earliestStart === null
                        ? null
                        : `${t('earliest', { date: date(quote.earliestStart) })} · `}
                      {t('validUntil', { date: date(quote.validUntil) })}
                      {quote.availabilityNote === null ? null : ` · ${quote.availabilityNote}`}
                    </p>
                  </>
                )}
                <div className="flex flex-wrap items-center gap-3">
                  {entry.lead.conversationId === null ? null : (
                    <Link
                      href={`/messages/${entry.lead.conversationId}` as Route}
                      className="text-sm text-link underline underline-offset-2"
                    >
                      {t('message', { name })}
                    </Link>
                  )}
                  {entry.bookHref === undefined ? null : (
                    <Link
                      href={entry.bookHref as Route}
                      className="text-sm text-link underline underline-offset-2"
                      data-testid="quote-book"
                    >
                      {t('book')}
                    </Link>
                  )}
                  {entry.canHire ? (
                    <form action={dispatch} onSubmit={submitWith(dispatch)}>
                      <CsrfField token={csrf} />
                      <input type="hidden" name="projectId" value={projectId} />
                      <input type="hidden" name="leadId" value={entry.lead.id} />
                      <Button type="submit" size="sm" loading={pending} data-testid="quote-hire">
                        {t('hire', { name })}
                      </Button>
                    </form>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <ServiceRefusal result={result} />
    </section>
  );
}

/* --------------------------------------------------------------- the rest */

/** "Broadcast updates" — one line to every business still on the project. */
export function BroadcastPanel({
  csrf,
  projectId,
  updates,
  locale,
}: {
  readonly csrf: string;
  readonly projectId: string;
  readonly updates: readonly { id: string; body: string; createdAt: string }[];
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('services.project.broadcast');
  const [result, dispatch, pending] = useActionState<
    ActionResult<ServiceProject> | undefined,
    FormData
  >(broadcastUpdate, IDLE);
  const error = errorFor(result, 'message');
  return (
    <section aria-labelledby="project-broadcast" className="flex flex-col gap-3">
      <h2 id="project-broadcast" className="type-h3">
        {t('heading')}
      </h2>
      {updates.length === 0 ? null : (
        <ul className="flex flex-col gap-2 text-sm" data-testid="project-updates">
          {updates.map((update) => (
            <li key={update.id} className="rounded-md bg-surface-sunken px-3 py-2">
              <span className="block text-xs text-foreground-muted">
                {new Intl.DateTimeFormat(locale, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }).format(new Date(update.createdAt))}
              </span>
              {update.body}
            </li>
          ))}
        </ul>
      )}
      <form
        action={dispatch}
        onSubmit={submitWith(dispatch)}
        className="flex flex-col gap-2"
        data-testid="broadcast-form"
      >
        <CsrfField token={csrf} />
        <input type="hidden" name="projectId" value={projectId} />
        <label htmlFor="project-update" className="text-sm font-medium">
          {t('message')}
        </label>
        <textarea
          id="project-update"
          name="message"
          rows={3}
          maxLength={2000}
          aria-describedby="project-update-hint"
          aria-invalid={error === undefined ? undefined : true}
          className={FIELD}
          data-testid="broadcast-message"
        />
        <p id="project-update-hint" className="text-xs text-foreground-muted">
          {error ?? t('hint')}
        </p>
        <ServiceRefusal result={result} />
        <Button
          type="submit"
          variant="secondary"
          loading={pending}
          className="self-start"
          data-testid="broadcast-send"
        >
          {pending ? t('sending') : t('send')}
        </Button>
      </form>
    </section>
  );
}

/** Close (done, hired or not) and withdraw — whichever the lifecycle still allows. */
export function FinishPanel({
  csrf,
  projectId,
  canClose,
  canCancel,
}: {
  readonly csrf: string;
  readonly projectId: string;
  readonly canClose: boolean;
  readonly canCancel: boolean;
}): React.JSX.Element {
  const t = useTranslations('services.project.finish');
  const [closed, close, closing] = useActionState<
    ActionResult<ServiceProject> | undefined,
    FormData
  >(closeProject, IDLE);
  const [cancelled, cancel, cancelling] = useActionState<
    ActionResult<ServiceProject> | undefined,
    FormData
  >(cancelProject, IDLE);
  return (
    <section aria-labelledby="project-finish" className="flex flex-col gap-3">
      <h2 id="project-finish" className="type-h3">
        {t('heading')}
      </h2>
      {canClose ? (
        <form
          action={close}
          onSubmit={submitWith(close)}
          className="flex flex-col gap-2"
          data-testid="close-form"
        >
          <CsrfField token={csrf} />
          <input type="hidden" name="projectId" value={projectId} />
          <label htmlFor="project-close-note" className="text-sm font-medium">
            {t('note')}
          </label>
          <input
            id="project-close-note"
            name="note"
            maxLength={500}
            className={FIELD}
            aria-describedby="project-close-hint"
          />
          <p id="project-close-hint" className="text-xs text-foreground-muted">
            {errorFor(closed, 'note') ?? t('noteHint')}
          </p>
          <ServiceRefusal result={closed} />
          <Button
            type="submit"
            variant="secondary"
            loading={closing}
            className="self-start"
            data-testid="project-close"
          >
            {t('close')}
          </Button>
        </form>
      ) : null}
      {canCancel ? (
        <form action={cancel} onSubmit={submitWith(cancel)} data-testid="cancel-form">
          <CsrfField token={csrf} />
          <input type="hidden" name="projectId" value={projectId} />
          <p className="mb-2 text-xs text-foreground-muted">{t('cancelHint')}</p>
          <ServiceRefusal result={cancelled} />
          <Button type="submit" variant="ghost" loading={cancelling} data-testid="project-cancel">
            {t('cancel')}
          </Button>
        </form>
      ) : null}
    </section>
  );
}
