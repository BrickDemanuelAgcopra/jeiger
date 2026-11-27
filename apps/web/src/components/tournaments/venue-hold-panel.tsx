'use client';

/**
 * TASK-247c (`TRN-6`, `RST-7`; PRD §12 q1412, q1416, q1417): the organizer's
 * requests to keep a golf or bowling round at a venue.
 *
 * A tournament names no venue, so the organizer first **searches** the public
 * venue search (a GET form, `?venueQ=`, read on the server as a visitor reads
 * it) and picks one of a result's offers; the request names a division and a
 * round, and the API reads the round's window from its start list. It is a
 * **request, never a hold**: the venue answers on its own console, and the
 * list shows each request's answer, its note and — for a bowling round — which
 * of the venue's lanes each start-list lane is. A request or an accepted hold
 * that may still be withdrawn (the venue booking machine's own answer) draws
 * Withdraw.
 *
 * The request form is a kept form (`useKeptForm`): a refusal (`no_tee_sheet`,
 * `no_lanes`, `no_start_list`, a request already standing) keeps every choice
 * and is worded here, never in the API's English.
 */

import { useEffect, useId } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, Button, Input } from '@jeiger/ui';
import type { TournamentVenueHoldView } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { requestVenueHold, withdrawVenueHold } from '@/actions/tournament.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TournamentFormError } from '@/components/tournaments/tournament-form-error';
import {
  VENUE_HOLD_FIELDS,
  VENUE_SEARCH_MAX,
  VENUE_SEARCH_PARAM,
  canWithdrawVenueHold,
  sortVenueHolds,
  venueHoldProblemOfCode,
  venueOfferValue,
} from '@/lib/tournament-venue-holds';

/** A venue the search found, with the offers a request may name. */
export interface VenueHoldChoice {
  readonly id: string;
  readonly name: string;
  readonly offers: readonly { readonly id: string; readonly name: string }[];
}

export interface VenueHoldPanelProps {
  readonly csrf: string;
  readonly tournamentId: string;
  /** The tournament's zone: a window is read where it is played. */
  readonly timezone: string;
  /** The page the search form submits to (this console). */
  readonly searchAction: string;
  /** The aggregate divisions a round may be asked for. */
  readonly divisions: readonly { readonly id: string; readonly name: string }[];
  readonly rounds: number;
  readonly holds: { readonly ok: boolean; readonly items: readonly TournamentVenueHoldView[] };
  /** What the search typed, if anything. */
  readonly query: string | undefined;
  /** The venues it found; `null` when the search could not be read. */
  readonly choices: readonly VenueHoldChoice[] | null;
}

const ALERT = 'rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground';

/** A venue-hold refusal worded by its problem, else the tournament refusal wording. */
function VenueHoldError({
  result,
}: {
  readonly result: ActionResult<null> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('tournaments.manage.venueHold');
  if (result === undefined || result.ok) return null;
  const problem = venueHoldProblemOfCode(result.code);
  if (problem === undefined) return <TournamentFormError result={result} />;
  return (
    <p role="alert" data-testid="venue-hold-refusal" data-problem={problem} className={ALERT}>
      {t(`problem.${problem}`)}
    </p>
  );
}

function WithdrawForm({
  csrf,
  tournamentId,
  hold,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly hold: TournamentVenueHoldView;
}): React.JSX.Element {
  const t = useTranslations('tournaments.manage.venueHold');
  const router = useRouter();
  const form = useKeptForm(withdrawVenueHold);
  useEffect(() => {
    if (form.result?.ok === true) router.refresh();
  }, [form.result, router]);
  return (
    <form {...form.formProps} className="flex flex-col gap-2" data-testid="venue-hold-withdraw">
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="bookingId" value={hold.bookingId} />
      <VenueHoldError result={form.result} />
      <div>
        <Button type="submit" size="sm" variant="secondary" disabled={form.pending}>
          {t('withdraw', { round: hold.round })}
        </Button>
      </div>
    </form>
  );
}

function RequestForm({
  csrf,
  tournamentId,
  divisions,
  rounds,
  choices,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly divisions: VenueHoldPanelProps['divisions'];
  readonly rounds: number;
  readonly choices: readonly VenueHoldChoice[];
}): React.JSX.Element {
  const t = useTranslations('tournaments.manage.venueHold');
  const router = useRouter();
  const ids = useId();
  const form = useKeptForm(requestVenueHold);
  useEffect(() => {
    if (form.result?.ok === true) router.refresh();
  }, [form.result, router]);
  const failed = form.result !== undefined && !form.result.ok ? form.result : undefined;
  const wrong = new Set(failed?.fieldErrors.map((error) => error.path) ?? []);
  const divisionId = `${ids}-division`;
  const roundId = `${ids}-round`;
  return (
    <form
      {...form.formProps}
      aria-label={t('requestLabel')}
      className="flex flex-col gap-3"
      data-testid="venue-hold-request"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm">{t('offerLegend')}</legend>
        {choices.map((venue) => (
          <div key={venue.id} className="flex flex-col gap-1" data-testid="venue-hold-choice">
            <p className="text-sm font-semibold">{venue.name}</p>
            {venue.offers.map((offer) => {
              const value = venueOfferValue(venue.id, offer.id);
              const id = `${ids}-${value}`;
              return (
                <div key={offer.id} className="flex items-center gap-2">
                  <input id={id} type="radio" name={VENUE_HOLD_FIELDS.offer} value={value} />
                  <label htmlFor={id} className="text-sm">
                    {offer.name}
                  </label>
                </div>
              );
            })}
          </div>
        ))}
        {wrong.has(VENUE_HOLD_FIELDS.offer) ? (
          <p className="text-xs text-danger" data-testid="venue-hold-offer-error">
            {t('offerMissing')}
          </p>
        ) : null}
      </fieldset>
      <div className="flex flex-wrap gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor={divisionId} className="text-xs">
            {t('division')}
          </label>
          <select
            id={divisionId}
            name={VENUE_HOLD_FIELDS.division}
            defaultValue={divisions[0]?.id ?? ''}
            aria-invalid={wrong.has(VENUE_HOLD_FIELDS.division) || undefined}
            className="h-10 rounded-input border border-border bg-surface-sunken px-3 text-sm"
          >
            {divisions.map((division) => (
              <option key={division.id} value={division.id}>
                {division.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={roundId} className="text-xs">
            {t('round')}
          </label>
          <select
            id={roundId}
            name={VENUE_HOLD_FIELDS.round}
            defaultValue="1"
            aria-invalid={wrong.has(VENUE_HOLD_FIELDS.round) || undefined}
            className="h-10 rounded-input border border-border bg-surface-sunken px-3 text-sm"
          >
            {Array.from({ length: rounds }, (_, index) => index + 1).map((round) => (
              <option key={round} value={round}>
                {t('roundN', { round })}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="text-xs text-foreground-muted">{t('requestHint')}</p>
      <VenueHoldError result={form.result} />
      <div>
        <Button type="submit" size="sm" disabled={form.pending}>
          {t('request')}
        </Button>
      </div>
    </form>
  );
}

export function VenueHoldPanel(props: VenueHoldPanelProps): React.JSX.Element {
  const { csrf, tournamentId, timezone, searchAction, divisions, rounds, holds, query, choices } =
    props;
  const t = useTranslations('tournaments.manage.venueHold');
  const tStatus = useTranslations('tournaments.manage.venueHold.status');
  const locale = useLocale();
  const searchId = useId();
  const when = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(iso));
  const listed = sortVenueHolds(holds.items);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-foreground-muted">{t('intro')}</p>
      {!holds.ok ? (
        <p className="text-sm text-foreground-muted">{t('unreadable')}</p>
      ) : listed.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="venue-holds">
          {listed.map((hold) => (
            <li
              key={hold.bookingId}
              className="flex flex-col gap-1 text-sm"
              data-testid="venue-hold"
              data-status={hold.status}
            >
              <p>
                <span className="font-semibold">
                  {t('line', { round: hold.round, start: t(`start.${hold.start}`) })}
                </span>{' '}
                <Badge>{tStatus(hold.status)}</Badge>
                {hold.held ? <> {t('held')}</> : null}
              </p>
              <p className="text-foreground-muted">
                {t('window', { from: when(hold.startsAt), to: when(hold.endsAt) })}
                {' · '}
                {t('players', { players: hold.players })}
              </p>
              {hold.lanes === undefined || hold.lanes.length === 0 ? null : (
                <ul className="flex flex-wrap gap-x-3 text-xs" data-testid="venue-hold-lanes">
                  {hold.lanes.map((lane) => (
                    <li key={lane.lane}>{t('lane', { lane: lane.lane, unit: lane.label })}</li>
                  ))}
                </ul>
              )}
              {hold.decidedAt === null ? null : (
                <p className="text-xs text-foreground-muted">
                  {t('decidedAt', { at: when(hold.decidedAt) })}
                </p>
              )}
              {hold.notes === null ? null : (
                <p className="text-xs" data-testid="venue-hold-notes">
                  {t('notes', { notes: hold.notes })}
                </p>
              )}
              {canWithdrawVenueHold(hold) ? (
                <WithdrawForm csrf={csrf} tournamentId={tournamentId} hold={hold} />
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <form
        method="get"
        action={searchAction}
        aria-label={t('searchLabel')}
        className="flex flex-wrap items-end gap-2"
        data-testid="venue-hold-search"
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={searchId} className="text-xs">
            {t('search')}
          </label>
          <Input
            id={searchId}
            name={VENUE_SEARCH_PARAM}
            maxLength={VENUE_SEARCH_MAX}
            defaultValue={query ?? ''}
            className="w-64"
          />
        </div>
        <Button type="submit" size="sm" variant="secondary">
          {t('searchButton')}
        </Button>
      </form>
      {query === undefined ? (
        <p className="text-xs text-foreground-muted">{t('searchFirst')}</p>
      ) : choices === null ? (
        <p className="text-sm text-foreground-muted">{t('searchUnreadable')}</p>
      ) : choices.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('searchNone', { query })}</p>
      ) : (
        <RequestForm
          csrf={csrf}
          tournamentId={tournamentId}
          divisions={divisions}
          rounds={rounds}
          choices={choices}
        />
      )}
    </div>
  );
}
