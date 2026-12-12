'use client';

/**
 * Host a Party / Get a Friendly Game Going — TASK-251 (`HOME-3`, `EVT-22`;
 * PRD §12 q1479, owner 2026-12-01).
 *
 * One form per occasion, reached from a venue's product card. Created, it is
 * an ordinary Meetup (start, length, description) plus the occasion's details;
 * editing (`mode: 'edit'`) changes the details only — the Meetup's own boxes
 * stay on its edit page.
 *
 * What the party asks follows Partiful (capacity and a waitlist, plus-ones,
 * approval, Maybe, who sees the guest list, a deadline, dress code, what to
 * bring, dietary needs, chip-in, reminders); the game follows Reclub and
 * CourtReserve (players, skill and a rating range, gender and age, a minimum
 * that calls it off, a drop-out cutoff, a fee per player), with a branch per
 * sport family — racket, team, golf. The schema in contracts is the judge.
 *
 * A refusal keeps every box (`useKeptForm`); the sport is the one controlled
 * value, because it decides which branch is drawn.
 */

import Link from 'next/link';
import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Icon, Input, Select } from '@jeiger/ui';
import {
  BOWLING_FORMATS,
  BOWLING_LENGTHS,
  GAME_GENDERS,
  GAME_GOLF_FORMATS,
  GAME_SKILLS,
  GAME_SPORTS,
  GOLF_TRANSPORT,
  GUEST_LIST_VISIBILITIES,
  PARTY_KINDS,
  PARTY_PAYERS,
  RACKET_FORMATS,
  RACKET_PARTNERS,
  RACKET_SCORING,
  RATING_SYSTEMS,
  TEAM_COURT_SIZES,
  TEAM_PICKS,
  TEAM_SIDES,
  minorToMajorString,
  sportFamilyOf,
  venueTypeKeyOfSport,
  type EventOccasion,
  type GameDetails,
  type GameSport,
  type PartyDetails,
} from '@jeiger/contracts';

import { createOccasionEvent, saveEventOccasion } from '@/actions/event.actions';
import { EventFormError } from '@/components/events/event-form-error';
import { FormSection as Section, TextArea, Toggle } from '@/components/events/form-pieces';
import { glassPanel } from '@/components/events/panels';
import { CsrfField, errorFor } from '@/components/forms/form-parts';
import { useKeptForm, type KeptFormAction } from '@/components/forms/kept-form';
import {
  VenueAvailabilityCalendar,
  type VenueCalendarPick,
} from '@/components/events/venue-availability-calendar';

type Common = {
  readonly csrf: string;
  readonly currency: string;
  readonly currencyDigits: number;
};

export type OccasionFormProps = Common &
  (
    | {
        readonly mode: 'create';
        readonly occasion: EventOccasion;
        readonly draftId: string;
        readonly timezone: string;
        readonly sportHint: GameSport | null;
        readonly venueName: string | null;
        /** TASK-281: the draft's venue, whose availability calendar a game shows. */
        readonly venueBusinessId?: string | null;
        readonly locale?: string;
      }
    | {
        readonly mode: 'edit';
        readonly eventId: string;
        readonly initial:
          | { readonly occasion: 'party'; readonly details: PartyDetails }
          | { readonly occasion: 'game'; readonly details: GameDetails };
      }
  );

const DURATIONS = [60, 90, 120, 180, 240, 300, 360, 480] as const;

/**
 * The date, time and length boxes — TASK-281 (`EVT-25`): a game at a venue
 * whose offer has an availability calendar draws it above them, and a free
 * cell fills them. Held in state so a pick can set them; React keeps them
 * across a refusal because the form dispatches from `onSubmit` (`useKeptForm`).
 */
function WhenFields(props: {
  readonly occasion: EventOccasion;
  readonly timezone: string;
  readonly dateError: string | undefined;
  readonly venueBusinessId: string | null;
  readonly venueTypeKey: string | null;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('events.occasion');
  // Uncontrolled, as every other box here: a pick writes the value through a ref.
  const dateRef = useRef<HTMLInputElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);
  const initialDuration = props.occasion === 'game' ? '120' : '180';
  const [duration, setDuration] = useState(initialDuration);
  const [pick, setPick] = useState<VenueCalendarPick | null>(null);
  const chosen = (next: VenueCalendarPick | null): void => {
    if (next !== null) {
      if (dateRef.current !== null) dateRef.current.value = next.date;
      if (timeRef.current !== null) timeRef.current.value = next.time;
      // TASK-284: the game's court count follows the courts picked.
      const courts = dateRef.current?.form?.elements.namedItem('racket.courts');
      if (courts instanceof HTMLInputElement) courts.value = String(next.unitIds.length);
    }
    setPick(next);
  };
  return (
    <>
      {props.venueBusinessId === null || props.venueTypeKey === null ? null : (
        <VenueAvailabilityCalendar
          businessId={props.venueBusinessId}
          venueTypeKey={props.venueTypeKey}
          durationMin={Number(duration)}
          formTimezone={props.timezone}
          locale={props.locale}
          selected={pick}
          onPick={chosen}
        />
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <Input
          ref={dateRef}
          label={t('date')}
          name="date"
          type="date"
          required
          onChange={() => setPick(null)}
          error={props.dateError}
        />
        <Input
          ref={timeRef}
          label={t('time')}
          name="time"
          type="time"
          required
          onChange={() => setPick(null)}
        />
        <Select
          label={t('duration')}
          name="durationMin"
          defaultValue={initialDuration}
          onChange={(value) => {
            setDuration(value);
            setPick(null);
          }}
          options={DURATIONS.map((minutes) => ({
            value: String(minutes),
            label: t('hours', { hours: minutes / 60 }),
          }))}
        />
      </div>
      {pick === null ? null : (
        <output className="block type-caption text-success" data-testid="venue-calendar-picked">
          {t('calendar.picked', { count: pick.unitIds.length })}
        </output>
      )}
      {/* TASK-284: the courts picked ride to the next step, which holds exactly those. */}
      {(pick?.unitIds ?? []).map((unitId) => (
        <input key={unitId} type="hidden" name="venueUnitId" value={unitId} />
      ))}
    </>
  );
}

export function OccasionForm(props: OccasionFormProps): React.JSX.Element {
  const t = useTranslations('events.occasion');
  const occasion = props.mode === 'create' ? props.occasion : props.initial.occasion;
  const create = props.mode === 'create';
  // Both actions answer with a redirect on success; only a refusal's shape is read here.
  const action: KeptFormAction<unknown> = create
    ? (createOccasionEvent as KeptFormAction<unknown>)
    : (saveEventOccasion as KeptFormAction<unknown>);
  const { result, pending, formProps } = useKeptForm(action);
  const party =
    props.mode === 'edit' && props.initial.occasion === 'party' ? props.initial.details : null;
  const game =
    props.mode === 'edit' && props.initial.occasion === 'game' ? props.initial.details : null;
  const err = (path: string): string | undefined => errorFor(result, path);

  return (
    <form
      {...formProps}
      aria-label={t(`${occasion}.formLabel`)}
      className={glassPanel({ hero: true })}
      data-occasion-form={occasion}
    >
      <CsrfField token={props.csrf} />
      <input type="hidden" name="occasion" value={occasion} />
      {props.mode === 'create' ? (
        <>
          <input type="hidden" name="draftId" value={props.draftId} />
          <input type="hidden" name="timezone" value={props.timezone} />
        </>
      ) : (
        <input type="hidden" name="eventId" value={props.eventId} />
      )}
      <EventFormError result={result} />

      {props.mode === 'create' ? (
        <Section title={t('whenHeading')}>
          {props.venueName === null ? null : (
            <p className="text-sm" data-testid="occasion-venue">
              <span className="text-foreground-muted">{t('venue')}: </span>
              {props.venueName}
            </p>
          )}
          <Input
            label={t(`${occasion}.titleLabel`)}
            placeholder={t(`${occasion}.titlePlaceholder`)}
            name="title"
            required
            maxLength={500}
            error={err('title')}
          />
          <WhenFields
            occasion={occasion}
            timezone={props.timezone}
            dateError={err('date')}
            venueBusinessId={props.venueBusinessId ?? null}
            venueTypeKey={occasion === 'game' ? venueTypeKeyOfSport(props.sportHint) : null}
            locale={props.locale ?? 'en'}
          />
          <p className="type-caption text-foreground-muted">
            {t('timezoneNote', { zone: props.timezone })}
          </p>
          {occasion === 'party' ? (
            <details className="flex flex-col gap-2" data-testid="party-date-poll">
              <summary className="cursor-pointer text-sm font-medium">{t('poll.summary')}</summary>
              <p className="type-caption text-foreground-muted">{t('poll.hint')}</p>
              {[1, 2, 3].map((index) => (
                <div key={index} className="grid gap-3 sm:grid-cols-2">
                  <Input
                    label={t('poll.date', { index: index + 1 })}
                    name={`pollDate${String(index)}`}
                    type="date"
                    error={err(`pollDate${String(index)}`)}
                  />
                  <Input
                    label={t('poll.time', { index: index + 1 })}
                    name={`pollTime${String(index)}`}
                    type="time"
                  />
                </div>
              ))}
            </details>
          ) : null}
          <TextArea label={t('description')} name="description" maxLength={4000} />
        </Section>
      ) : null}

      {occasion === 'party' ? (
        <PartyFields
          initial={party}
          err={err}
          currency={props.currency}
          digits={props.currencyDigits}
        />
      ) : (
        <GameFields
          initial={game}
          hint={props.mode === 'create' ? props.sportHint : null}
          err={err}
          currency={props.currency}
          digits={props.currencyDigits}
        />
      )}

      <Button
        type="submit"
        loading={pending}
        className="self-start"
        iconRight={<Icon name={create ? 'arrow-right' : 'check'} />}
      >
        {create ? t(`${occasion}.create`) : t('save')}
      </Button>
      {create ? <p className="type-caption text-foreground-muted">{t('nextStep')}</p> : null}
    </form>
  );
}

/* -------------------------------------------------------------------- party */

function PartyFields({
  initial,
  err,
  currency,
  digits,
}: {
  readonly initial: PartyDetails | null;
  readonly err: (path: string) => string | undefined;
  readonly currency: string;
  readonly digits: number;
}): React.JSX.Element {
  const t = useTranslations('events.occasion');
  const [payer, setPayer] = useState<string>(initial?.payer ?? 'host');

  return (
    <>
      <Section title={t('party.guestsHeading')}>
        <Select
          label={t('party.kind')}
          name="partyKind"
          defaultValue={initial?.partyKind ?? 'birthday'}
          options={PARTY_KINDS.map((kind) => ({ value: kind, label: t(`party.kinds.${kind}`) }))}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            label={t('party.capacity')}
            hint={t('party.capacityHint')}
            name="capacity"
            type="number"
            min={2}
            max={5000}
            defaultValue={initial?.capacity}
            error={err('capacity')}
          />
          <Input
            label={t('party.plusOnes')}
            name="plusOnesPerGuest"
            type="number"
            min={0}
            max={10}
            defaultValue={initial?.plusOnesPerGuest ?? 1}
            error={err('plusOnesPerGuest')}
          />
        </div>
        <Toggle
          name="waitlist"
          label={t('party.waitlist')}
          on={initial?.waitlist ?? false}
          error={err('waitlist')}
        />
        <Toggle
          name="plusOneNamesRequired"
          label={t('party.plusOneNames')}
          on={initial?.plusOneNamesRequired ?? false}
          error={err('plusOneNamesRequired')}
        />
        <Toggle
          name="guestApproval"
          label={t('party.approval')}
          on={initial?.guestApproval ?? false}
        />
        <Toggle name="allowMaybe" label={t('party.allowMaybe')} on={initial?.allowMaybe ?? true} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            label={t('party.guestList')}
            name="guestListVisibility"
            defaultValue={initial?.guestListVisibility ?? 'everyone'}
            options={GUEST_LIST_VISIBILITIES.map((value) => ({
              value,
              label: t(`party.guestLists.${value}`),
            }))}
          />
          <Input
            label={t('party.rsvpClose')}
            hint={t('party.rsvpCloseHint')}
            name="rsvpCloseHours"
            type="number"
            min={1}
            max={720}
            defaultValue={initial?.rsvpCloseHours}
            error={err('rsvpCloseHours')}
          />
        </div>
        <Toggle
          name="guestsCanInvite"
          label={t('party.guestsCanInvite')}
          on={initial?.guestsCanInvite ?? false}
        />
        <Input
          label={t('party.guestInviteMax')}
          name="guestInviteMax"
          type="number"
          min={1}
          max={50}
          defaultValue={initial?.guestInviteMax ?? 15}
          error={err('guestInviteMax')}
        />
        <Toggle
          name="addressGoingOnly"
          label={t('party.addressGoingOnly')}
          on={initial?.addressGoingOnly ?? false}
        />
      </Section>

      <Section title={t('party.extrasHeading')}>
        <Input
          label={t('party.dressCode')}
          placeholder={t('party.dressCodePlaceholder')}
          name="dressCode"
          maxLength={120}
          defaultValue={initial?.dressCode}
          error={err('dressCode')}
        />
        <TextArea
          label={t('party.bring')}
          hint={t('party.bringHint')}
          name="bringList"
          defaultValue={initial?.bringList.join('\n')}
          error={err('bringList')}
        />
        <Toggle name="askDietary" label={t('party.dietary')} on={initial?.askDietary ?? true} />
        <Toggle name="reminders" label={t('party.reminders')} on={initial?.reminders ?? true} />
      </Section>

      <Section title={t('party.costHeading')}>
        <Select
          label={t('party.payer')}
          name="payer"
          value={payer}
          onChange={setPayer}
          options={PARTY_PAYERS.map((value) => ({ value, label: t(`party.payers.${value}`) }))}
        />
        {payer === 'chip_in' ? (
          <Input
            label={t('party.chipIn', { currency })}
            name="chipIn"
            inputMode="decimal"
            mono
            defaultValue={
              initial?.chipInMinor === undefined
                ? undefined
                : minorToMajorString(initial.chipInMinor, digits)
            }
            error={err('chipInMinor')}
          />
        ) : null}
        <p className="type-caption text-foreground-muted">{t('party.costNote')}</p>
        <TextArea
          label={t('note')}
          name="note"
          maxLength={500}
          defaultValue={initial?.note}
          error={err('note')}
        />
      </Section>
    </>
  );
}

/* --------------------------------------------------------------------- game */

const RATING_FOR: Partial<Record<GameSport, string>> = {
  pickleball: 'dupr',
  tennis: 'ntrp',
  padel: 'utr',
  golf: 'handicap',
};

function GameFields({
  initial,
  hint,
  err,
  currency,
  digits,
}: {
  readonly initial: GameDetails | null;
  readonly hint: GameSport | null;
  readonly err: (path: string) => string | undefined;
  readonly currency: string;
  readonly digits: number;
}): React.JSX.Element {
  const t = useTranslations('events.occasion');
  const [sport, setSport] = useState<GameSport>(initial?.sport ?? hint ?? 'pickleball');
  const family = sportFamilyOf(sport);
  const golf = initial?.golf;
  const racket = initial?.racket;
  const team = initial?.team;
  const bowling = initial?.bowling;
  // TASK-261 (q1486): an outing's tee times and contests are the tournament
  // flow's now; a game saved with them still shows them, so a save keeps them.
  const outing =
    golf !== undefined &&
    (golf.teeTimes > 1 ||
      golf.closestToPinHole !== undefined ||
      golf.longestDriveHole !== undefined);
  const option = (group: string) => (value: string | number) => ({
    value: String(value),
    label: t(`game.${group}.${String(value)}`),
  });

  return (
    <>
      <Section title={t('game.whoHeading')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            label={t('game.sport')}
            name="sport"
            value={sport}
            onChange={(value) => setSport(value as GameSport)}
            options={GAME_SPORTS.map(option('sports'))}
          />
          {sport === 'other' ? (
            <Input
              label={t('game.sportName')}
              name="sportName"
              maxLength={60}
              defaultValue={initial?.sportName}
              error={err('sportName')}
            />
          ) : null}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            label={t('game.playersMin')}
            name="playersMin"
            type="number"
            min={2}
            max={500}
            required
            defaultValue={initial?.playersMin ?? (family === 'golf' ? 4 : 4)}
            error={err('playersMin')}
          />
          <Input
            label={t('game.playersMax')}
            name="playersMax"
            type="number"
            min={2}
            max={500}
            required
            defaultValue={initial?.playersMax ?? (family === 'team' ? 10 : 8)}
            error={err('playersMax')}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Select
            label={t('game.skill')}
            name="skill"
            defaultValue={initial?.skill ?? 'any'}
            options={GAME_SKILLS.map(option('skills'))}
          />
          <Select
            key={`rating-${sport}`}
            label={t('game.rating')}
            name="rating.system"
            defaultValue={initial?.rating?.system ?? RATING_FOR[sport] ?? ''}
            options={[
              { value: '', label: t('game.ratingNone') },
              ...RATING_SYSTEMS.map(option('ratings')),
            ]}
          />
          <div className="grid grid-cols-2 gap-2">
            <Input
              label={t('game.ratingMin')}
              name="rating.min"
              inputMode="decimal"
              defaultValue={initial?.rating?.min}
              error={err('rating.min')}
            />
            <Input
              label={t('game.ratingMax')}
              name="rating.max"
              inputMode="decimal"
              defaultValue={initial?.rating?.max}
              error={err('rating.max')}
            />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Select
            label={t('game.gender')}
            name="gender"
            defaultValue={initial?.gender ?? 'any'}
            options={GAME_GENDERS.map(option('genders'))}
          />
          <Input
            label={t('game.ageMin')}
            name="ageMin"
            type="number"
            min={13}
            max={99}
            defaultValue={initial?.ageMin}
            error={err('ageMin')}
          />
          <Input
            label={t('game.ageMax')}
            name="ageMax"
            type="number"
            min={13}
            max={99}
            defaultValue={initial?.ageMax}
            error={err('ageMax')}
          />
        </div>
        <Toggle
          name="hostApproval"
          label={t('game.hostApproval')}
          on={initial?.hostApproval ?? false}
        />
        <Toggle name="waitlist" label={t('game.waitlist')} on={initial?.waitlist ?? true} />
        <Toggle
          name="competitive"
          label={t('game.competitive')}
          on={initial?.competitive ?? false}
        />
        <p className="type-caption -mt-2 text-foreground-muted">{t('game.competitiveHint')}</p>
      </Section>

      {family === 'racket' ? (
        <Section title={t('game.racketHeading')} testId="game-racket">
          <div className="grid gap-3 sm:grid-cols-3">
            <Select
              label={t('game.format')}
              name="racket.format"
              defaultValue={racket?.format ?? 'doubles'}
              options={RACKET_FORMATS.map(option('racketFormats'))}
            />
            <Select
              label={t('game.partner')}
              name="racket.partner"
              defaultValue={racket?.partner ?? 'rotate'}
              options={RACKET_PARTNERS.map(option('partners'))}
            />
            <Input
              label={t('game.courts')}
              name="racket.courts"
              type="number"
              min={1}
              max={50}
              defaultValue={racket?.courts ?? 1}
              error={err('racket.courts')}
            />
            <Select
              label={t('game.scoring')}
              name="racket.scoring"
              defaultValue={racket?.scoring ?? (sport === 'pickleball' ? 'side_out' : 'rally')}
              options={RACKET_SCORING.map(option('scorings'))}
            />
          </div>
          <Toggle
            name="racket.ballsProvided"
            label={t('game.balls')}
            on={racket?.ballsProvided ?? false}
          />
        </Section>
      ) : null}

      {family === 'team' ? (
        <Section title={t('game.teamHeading')} testId="game-team">
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label={t('game.sides')}
              name="team.sides"
              defaultValue={team?.sides ?? (sport === 'basketball' ? '5v5' : '6v6')}
              options={TEAM_SIDES.map((value) => ({ value, label: value }))}
            />
            <Select
              label={t('game.courtSize')}
              name="team.courtSize"
              defaultValue={team?.courtSize ?? 'full'}
              options={TEAM_COURT_SIZES.map(option('courtSizes'))}
            />
            <Select
              label={t('game.teams')}
              name="team.teams"
              defaultValue={team?.teams ?? 'on_site'}
              options={TEAM_PICKS.map(option('picks'))}
            />
            <Input
              label={t('game.playTo')}
              hint={t('game.playToHint')}
              name="team.playTo"
              type="number"
              min={1}
              max={200}
              defaultValue={team?.playTo}
              error={err('team.playTo')}
            />
          </div>
        </Section>
      ) : null}

      {family === 'golf' ? (
        <Section title={t('game.golfHeading')} testId="game-golf">
          <div className="grid gap-3 sm:grid-cols-3">
            <Select
              label={t('game.holes')}
              name="golf.holes"
              defaultValue={String(golf?.holes ?? 18)}
              options={[
                { value: '9', label: t('game.holesCount', { holes: 9 }) },
                { value: '18', label: t('game.holesCount', { holes: 18 }) },
              ]}
            />
            <Select
              label={t('game.golfFormat')}
              name="golf.format"
              defaultValue={golf?.format ?? 'stroke_net'}
              options={GAME_GOLF_FORMATS.map(option('golfFormats'))}
            />
            <Select
              label={t('game.transport')}
              name="golf.transport"
              defaultValue={golf?.transport ?? 'either'}
              options={GOLF_TRANSPORT.map(option('transports'))}
            />
            {outing ? (
              <>
                <Input
                  label={t('game.teeTimes')}
                  hint={t('game.teeTimesHint')}
                  name="golf.teeTimes"
                  type="number"
                  min={1}
                  max={30}
                  defaultValue={golf?.teeTimes ?? 1}
                  error={err('golf.teeTimes')}
                />
                <Input
                  label={t('game.teeInterval')}
                  name="golf.teeIntervalMin"
                  type="number"
                  min={6}
                  max={20}
                  defaultValue={golf?.teeIntervalMin ?? 10}
                  error={err('golf.teeIntervalMin')}
                />
              </>
            ) : null}
            <Input
              label={t('game.groupSize')}
              name="golf.groupSize"
              type="number"
              min={2}
              max={4}
              defaultValue={golf?.groupSize ?? 4}
              error={err('golf.groupSize')}
            />
            <Input
              label={t('game.teeBox')}
              placeholder={t('game.teeBoxPlaceholder')}
              name="golf.teeBox"
              maxLength={40}
              defaultValue={golf?.teeBox}
            />
            {outing ? (
              <>
                <Input
                  label={t('game.closestToPin')}
                  name="golf.closestToPinHole"
                  type="number"
                  min={1}
                  max={18}
                  defaultValue={golf?.closestToPinHole}
                  error={err('golf.closestToPinHole')}
                />
                <Input
                  label={t('game.longestDrive')}
                  name="golf.longestDriveHole"
                  type="number"
                  min={1}
                  max={18}
                  defaultValue={golf?.longestDriveHole}
                  error={err('golf.longestDriveHole')}
                />
              </>
            ) : null}
          </div>
          <Toggle
            name="golf.useHandicaps"
            label={t('game.useHandicaps')}
            on={golf?.useHandicaps ?? true}
          />
          <Toggle
            name="golf.pairWithStrangers"
            label={t('game.pairWithStrangers')}
            on={golf?.pairWithStrangers ?? false}
          />
          <fieldset className="flex flex-col gap-2">
            <legend className="type-caption mb-1 text-foreground-muted">
              {t('game.feeCovers')}
            </legend>
            <Toggle
              name="golf.includesGreenFee"
              label={t('game.greenFee')}
              on={golf?.includesGreenFee ?? true}
            />
            <Toggle
              name="golf.includesCart"
              label={t('game.cart')}
              on={golf?.includesCart ?? false}
            />
            <Toggle
              name="golf.includesMeal"
              label={t('game.meal')}
              on={golf?.includesMeal ?? false}
            />
          </fieldset>
          <p className="type-caption text-foreground-muted">
            {t('game.tournamentNote')}{' '}
            <Link href="/tournaments/new" className="underline underline-offset-4">
              {t('game.tournamentLink')}
            </Link>
          </p>
        </Section>
      ) : null}

      {family === 'bowling' ? (
        <Section title={t('game.bowlingHeading')} testId="game-bowling">
          <div className="grid gap-3 sm:grid-cols-3">
            <Input
              label={t('game.lanes')}
              name="bowling.lanes"
              type="number"
              min={1}
              max={50}
              defaultValue={bowling?.lanes ?? 1}
              error={err('bowling.lanes')}
            />
            <Input
              label={t('game.perLane')}
              hint={t('game.perLaneHint')}
              name="bowling.perLane"
              type="number"
              min={1}
              max={6}
              defaultValue={bowling?.perLane ?? 4}
              error={err('bowling.perLane')}
            />
            <Select
              label={t('game.bowlingFormat')}
              name="bowling.format"
              defaultValue={bowling?.format ?? 'standard'}
              options={BOWLING_FORMATS.map(option('bowlingFormats'))}
            />
            <Select
              label={t('game.length')}
              name="bowling.length"
              defaultValue={bowling?.length ?? 'games'}
              options={BOWLING_LENGTHS.map(option('lengths'))}
            />
            <Input
              label={t('game.games')}
              hint={t('game.gamesHint')}
              name="bowling.games"
              type="number"
              min={1}
              max={10}
              defaultValue={bowling?.games ?? 3}
              error={err('bowling.games')}
            />
            <Input
              label={t('game.hours')}
              hint={t('game.hoursHint')}
              name="bowling.hours"
              type="number"
              min={1}
              max={6}
              defaultValue={bowling?.hours ?? 2}
              error={err('bowling.hours')}
            />
          </div>
          <Toggle name="bowling.shoes" label={t('game.shoes')} on={bowling?.shoes ?? true} />
          <Toggle
            name="bowling.useHandicap"
            label={t('game.bowlingHandicap')}
            on={bowling?.handicap !== undefined}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label={t('game.handicapBasis')}
              name="bowling.handicapBasis"
              type="number"
              min={150}
              max={300}
              defaultValue={bowling?.handicap?.basis ?? 220}
              error={err('bowling.handicap.basis')}
            />
            <Input
              label={t('game.handicapPct')}
              name="bowling.handicapPct"
              type="number"
              min={0}
              max={100}
              defaultValue={bowling?.handicap?.pct ?? 100}
              error={err('bowling.handicap.pct')}
            />
          </div>
        </Section>
      ) : null}

      <Section title={t('game.rulesHeading')}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Input
            label={t('game.cost', { currency })}
            hint={t('game.costHint')}
            name="costPerPlayer"
            inputMode="decimal"
            mono
            defaultValue={
              initial?.costPerPlayerMinor === undefined
                ? undefined
                : minorToMajorString(initial.costPerPlayerMinor, digits)
            }
            error={err('costPerPlayerMinor')}
          />
          <Input
            label={t('game.autoCancel')}
            hint={t('game.autoCancelHint')}
            name="autoCancelHours"
            type="number"
            min={1}
            max={168}
            defaultValue={initial?.autoCancelHours}
            error={err('autoCancelHours')}
          />
          <Input
            label={t('game.withdraw')}
            hint={t('game.withdrawHint')}
            name="withdrawCutoffHours"
            type="number"
            min={0}
            max={168}
            defaultValue={initial?.withdrawCutoffHours}
            error={err('withdrawCutoffHours')}
          />
        </div>
        <Input
          label={t('game.bring')}
          placeholder={t('game.bringPlaceholder')}
          name="bring"
          maxLength={200}
          defaultValue={initial?.bring}
          error={err('bring')}
        />
        <TextArea
          label={t('note')}
          name="note"
          maxLength={500}
          defaultValue={initial?.note}
          error={err('note')}
        />
      </Section>
    </>
  );
}
