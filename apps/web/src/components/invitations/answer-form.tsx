'use client';

/**
 * Approve / Reject / Counter-propose (P53 · `CS-5`; PDD §8.4; feature map §12).
 *
 * > "Invitation is a **form** with Approve / Reject / **Counter-propose** (new
 * > %, date, venue), reachable via secure expiring link or in-app"
 *
 * One component for both doors — `mode` picks the Server Action: the link's
 * binds the answer to the token and the participant id, the app's to the
 * session. Everything the form offers is the server's `InvitationForm`:
 *
 * - **the actions** — an answered, expired or closed invitation has none, and
 *   Counter-propose is absent once the rounds are used (the API's `formFor`);
 * - **the counter fields** — a share only where `pctSteps` is not `null` (never
 *   under the RPS Challenge), and only one of those steps; a time; a venue from
 *   the same venue search the organizer's form uses. Any or all of them,
 *   because the API takes all three in one proposal.
 *
 * The buttons are the kit's `InvitationDecisionBar` in form mode: real submit
 * buttons carrying `action`, so the form works before hydration; Counter-propose only opens the fields. Enter in the venue
 * search runs the search instead of submitting — otherwise it would press the
 * first submit button in the form, which is Approve.
 *
 * Refusals land on the field they name (`pct`, `startsAt`, `venueId`, and the
 * whole proposal as `counter`), and a proposal that was refused keeps what was
 * typed, which is why its inputs are controlled. They start empty: a field left
 * empty is not part of the proposal, so pre-filling the event's own time would
 * propose it back.
 */

import { useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Button, Icon, Input, InvitationDecisionBar, Select } from '@jeiger/ui';
import type { InvitationForm, VenueResult } from '@jeiger/contracts';

import { answerInvitationByLink, answerMyInvitation } from '@/actions/invitation.actions';
import { CsrfField, errorFor, FormError } from '@/components/forms/form-parts';
import { panelTile } from '@/components/events/panels';
import { availabilityTone } from '@/components/events/venue-picker';

interface Common {
  readonly csrf: string;
  readonly eventId: string;
  readonly idempotencyKey: string;
  readonly form: InvitationForm;
  /** The event's IANA zone; a counter's time is typed in it. */
  readonly timezone: string;
  /** For the venue search's availability hint. */
  readonly startsAt: string | null;
  readonly durationMin: number | null;
  readonly partySize: number;
}

export type AnswerFormProps =
  | (Common & {
      readonly mode: 'link';
      readonly participantId: string;
      readonly token: string;
    })
  | (Common & { readonly mode: 'app' });

const COUNTER_FIELDS = ['counter', 'pct', 'startsAt', 'venueId'] as const;

export function AnswerForm(props: AnswerFormProps): React.JSX.Element {
  const { csrf, eventId, idempotencyKey, form, timezone } = props;
  const t = useTranslations('invitations.answer');
  const [result, formAction, pending] = useActionState(
    props.mode === 'link' ? answerInvitationByLink : answerMyInvitation,
    undefined,
  );
  const panelId = useId();

  const [opened, setOpened] = useState(false);
  const [pct, setPct] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [venue, setVenue] = useState<{ id: string; name: string } | null>(null);

  const counterRefused = COUNTER_FIELDS.some((path) => errorFor(result, path) !== undefined);
  const open = opened || counterRefused;
  const canApprove = form.actions.includes('approve');
  const canReject = form.actions.includes('reject');
  const canCounter = form.actions.includes('counter');

  if (form.actions.length === 0) {
    return (
      <p className={panelTile('block text-sm')} data-testid="invitation-closed">
        {t('noActions')}
      </p>
    );
  }

  return (
    <form action={formAction} aria-label={t('formLabel')} className="flex flex-col gap-4">
      <CsrfField token={csrf} />
      <input type="hidden" name="eventId" value={eventId} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <input type="hidden" name="timezone" value={timezone} />
      {props.mode === 'link' ? (
        <>
          <input type="hidden" name="participantId" value={props.participantId} />
          <input type="hidden" name="token" value={props.token} />
        </>
      ) : null}

      <FormError result={result} />

      {/*
        The kit's decision bar (feature map §12): Approve across the top, then
        Counter-propose and Reject. Approve and Reject submit `action`;
        Counter-propose only opens the fields below.
      */}
      <InvitationDecisionBar
        submitName="action"
        labels={{ approve: t('approve'), counter: t('counter'), reject: t('reject') }}
        canApprove={canApprove}
        canCounter={canCounter}
        canReject={canReject}
        busy={pending}
        counterExpanded={open}
        counterControls={panelId}
        onDecide={(decision) => {
          if (decision === 'counter') setOpened(!open);
        }}
      />
      <p className="text-xs text-foreground-muted">{t('approveNote')}</p>

      {canCounter && open ? (
        <fieldset
          id={panelId}
          // The kit's counter-proposal panel (`CounterProposalPanel`): a solid
          // card with the UV edge, inside the glass answer panel. The kit's
          // component is not used because it takes one kind per round, and
          // this form sends a share, a time and a venue in one proposal.
          className={panelTile('rounded-card gap-4 border-uv p-4 sm:p-5')}
          aria-describedby={`${panelId}-hint`}
        >
          <legend className="type-h3 px-1">{t('counterHeading')}</legend>
          <p id={`${panelId}-hint`} className="text-sm text-foreground-muted">
            {t('counterHint')}
          </p>
          {errorFor(result, 'counter') === undefined ? null : (
            <p role="alert" className="text-sm text-danger" data-testid="counter-error">
              {errorFor(result, 'counter')}
            </p>
          )}

          {form.counter.pctSteps === null ? null : (
            <div className="flex flex-col gap-1">
              <Select
                label={t('pctLabel')}
                name="pct"
                value={pct}
                onChange={setPct}
                options={[
                  { value: '', label: t('pctNone') },
                  ...form.counter.pctSteps.map((step) => ({
                    value: String(step),
                    label: `${step}%`,
                  })),
                ]}
                aria-invalid={errorFor(result, 'pct') === undefined ? undefined : true}
              />
              {errorFor(result, 'pct') === undefined ? null : (
                <p role="alert" className="text-xs text-danger">
                  {errorFor(result, 'pct')}
                </p>
              )}
            </div>
          )}

          {form.counter.startsAt ? (
            <div className="flex flex-col gap-1">
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  label={t('dateLabel')}
                  name="date"
                  type="date"
                  value={date}
                  onChange={(change) => setDate(change.target.value)}
                  error={errorFor(result, 'startsAt')}
                />
                <Input
                  label={t('timeLabel')}
                  name="time"
                  type="time"
                  value={time}
                  onChange={(change) => setTime(change.target.value)}
                />
              </div>
              <p className="text-xs text-foreground-muted">{t('timeHint', { zone: timezone })}</p>
            </div>
          ) : null}

          {form.counter.venueId ? (
            <VenueSearch
              chosen={venue}
              onChoose={setVenue}
              error={errorFor(result, 'venueId')}
              startsAt={props.startsAt}
              durationMin={props.durationMin}
              partySize={props.partySize}
            />
          ) : null}
          <input type="hidden" name="venueId" value={venue?.id ?? ''} />

          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              name="action"
              value="counter"
              variant="uv"
              loading={pending}
              iconRight={<Icon name="send" />}
            >
              {t('counterSend')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setOpened(false)}>
              {t('counterBack')}
            </Button>
          </div>
        </fieldset>
      ) : null}
    </form>
  );
}

interface VenueSearchProps {
  readonly chosen: { id: string; name: string } | null;
  readonly onChoose: (venue: { id: string; name: string } | null) => void;
  readonly error: string | undefined;
  readonly startsAt: string | null;
  readonly durationMin: number | null;
  readonly partySize: number;
}

/**
 * The venue half of a counter-proposal: `/api/venues`, the public relay the
 * organizer's venue picker uses, with the event's slot so each result carries
 * P44's availability hint. A hint only — the API checks the venue is bookable
 * when the proposal arrives, and again when the organizer approves it.
 */
function VenueSearch(props: VenueSearchProps): React.JSX.Element {
  const t = useTranslations('invitations.answer');
  const tHint = useTranslations('events.venue');
  const inputId = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<readonly VenueResult[] | undefined>(undefined);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);

  const search = async (): Promise<void> => {
    setSearching(true);
    setFailed(false);
    const params = new URLSearchParams({ limit: '10' });
    if (query.trim().length > 0) params.set('q', query.trim());
    if (props.startsAt !== null) {
      params.set('startsAt', props.startsAt);
      if (props.durationMin !== null) params.set('durationMin', String(props.durationMin));
      params.set('partySize', String(Math.max(1, props.partySize)));
    }
    try {
      const response = await fetch(`/api/venues?${params.toString()}`);
      if (!response.ok) throw new Error(String(response.status));
      const page = (await response.json()) as { items: VenueResult[] };
      setResults(page.items);
    } catch {
      setFailed(true);
      setResults(undefined);
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-end gap-2">
        <Input
          id={inputId}
          label={t('venueLabel')}
          type="search"
          value={query}
          onChange={(change) => setQuery(change.target.value)}
          onKeyDown={(key) => {
            if (key.key === 'Enter') {
              key.preventDefault();
              void search();
            }
          }}
          containerClassName="flex-1"
          error={props.error}
        />
        <Button type="button" variant="secondary" loading={searching} onClick={() => void search()}>
          {t('venueSearch')}
        </Button>
      </div>
      {props.chosen === null ? null : (
        <p className="flex items-center gap-2 text-sm" data-testid="counter-venue">
          <span>{t('venueChosen', { name: props.chosen.name })}</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => props.onChoose(null)}>
            {t('venueClear')}
          </Button>
        </p>
      )}
      {failed ? (
        <p role="alert" className="text-xs text-danger">
          {t('venueFailed')}
        </p>
      ) : null}
      {results === undefined ? null : results.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('venueNone')}</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('venueResults')}>
          {results.map((result) => (
            <li
              key={result.id}
              className={panelTile('flex-row flex-wrap items-center justify-between gap-2 p-2')}
            >
              <span className="flex flex-col text-sm">
                <span className="font-semibold">{result.name}</span>
                {result.availability === null ? null : (
                  <Badge size="sm" tone={availabilityTone(result.availability.status)}>
                    {tHint(`availability.${result.availability.status}`)}
                  </Badge>
                )}
              </span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                aria-label={t('venueChoose', { name: result.name })}
                onClick={() => props.onChoose({ id: result.id, name: result.name })}
              >
                {t('venueChooseShort')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
