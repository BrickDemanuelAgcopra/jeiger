/**
 * Host a Party / Get a Friendly Game Going on the phone — TASK-251b (`HOME-3`,
 * `EVT-23`; PRD §12 q1479).
 *
 * Reached from a venue's card sheet or product screen with the card's Meetup
 * draft. One screen: a title and the occasion's details, then the Meetup is
 * created from the draft, the details are saved beside it
 * (`PUT /events/:id/occasion`), and the edit screen opens for the date,
 * invitations and the cost — `events/new`'s arrangement.
 *
 * The boxes hold text keyed by the web form's own names (`golf.holes`,
 * `rating.min`), and `occasionDetailsFromForm` in contracts shapes them, so
 * the phone and the web send the same object and a refusal names the same box.
 * Every box is judged before anything is created.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import {
  EventOccasionSchema,
  EventOccasionWriteSchema,
  GAME_GENDERS,
  GAME_GOLF_FORMATS,
  GAME_SKILLS,
  GAME_SPORTS,
  GUEST_LIST_VISIBILITIES,
  PARTY_KINDS,
  PARTY_PAYERS,
  BOWLING_FORMATS,
  BOWLING_LENGTHS,
  GOLF_TRANSPORT,
  RACKET_FORMATS,
  RACKET_SCORING,
  TEAM_COURT_SIZES,
  TEAM_SIDES,
  currencyDigits,
  occasionDetailsFromForm,
  occasionFieldPath,
  sportFamilyOf,
  venueTypeKeyOfSport,
  type EventDraft,
  type EventOccasion,
  type GameSport,
} from '@jeiger/contracts';
import { Button, Input, Select, Switch, useTheme } from '@jeiger/ui-native';

import { Screen, ScreenHeader } from '@/components/Screen';
import { ApiError } from '@/lib/api/client';
import { describeError, fieldErrorsOf } from '@/lib/api/describe';
import { createEvent, eventDraft, patchEvent, setOccasion } from '@/lib/api/events';
import { VenueCalendar } from '@/components/events/VenueCalendar';
import { CALENDAR_DURATIONS, type VenueCalendarPick } from '@/lib/venue-calendar';

/** A calendar pick, tagged with what it was made for, so a changed sport or length drops it. */
interface TaggedPick {
  readonly pick: VenueCalendarPick;
  readonly timezone: string;
  readonly venueTypeKey: string;
  readonly durationMin: number;
}

/** Readable words for the closed lists; the web's copy, in English. */
const WORDS: Readonly<Record<string, string>> = {
  birthday: 'Birthday',
  anniversary: 'Anniversary',
  graduation: 'Graduation',
  holiday: 'Holiday party',
  bachelor: 'Bachelor / bachelorette',
  shower: 'Baby or bridal shower',
  reunion: 'Reunion',
  work: 'Work party',
  dinner: 'Dinner party',
  just_because: 'Just because',
  other: 'Something else',
  everyone: 'Everyone invited',
  count_only: 'Only how many are going',
  hidden: 'Only me and co-hosts',
  host: 'I’m covering it',
  split: 'We split it',
  chip_in: 'Guests chip in',
  any: 'Any',
  beginner: 'Beginner',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
  competitive: 'Competitive',
  men: 'Men',
  women: 'Women',
  mixed: 'Mixed teams',
  singles: 'Singles',
  doubles: 'Doubles',
  mixed_doubles: 'Mixed doubles',
  open_play: 'Open play',
  round_robin: 'Round robin',
  americano: 'Americano',
  half: 'Half court',
  full: 'Full court',
  stroke_gross: 'Stroke play (gross)',
  stroke_net: 'Stroke play (net)',
  stableford: 'Stableford',
  scramble: 'Scramble',
  best_ball: 'Best ball',
  match_play: 'Match play',
  skins: 'Skins',
  pickleball: 'Pickleball',
  tennis: 'Tennis',
  padel: 'Padel',
  badminton: 'Badminton',
  squash: 'Squash',
  table_tennis: 'Table tennis',
  basketball: 'Basketball',
  volleyball: 'Volleyball',
  soccer: 'Soccer',
  futsal: 'Futsal',
  golf: 'Golf',
  bowling: 'Bowling',
  billiards: 'Billiards',
};

const optionsOf = (values: readonly string[]) =>
  values.map((value) => ({ value, label: WORDS[value] ?? value }));

/** What each occasion's boxes start as (the web form's defaults). */
const STARTING: Readonly<Record<EventOccasion, Readonly<Record<string, string>>>> = {
  party: {
    partyKind: 'birthday',
    plusOnesPerGuest: '1',
    allowMaybe: 'on',
    guestListVisibility: 'everyone',
    askDietary: 'on',
    reminders: 'on',
    payer: 'host',
  },
  game: {
    sport: 'pickleball',
    playersMin: '4',
    playersMax: '8',
    skill: 'any',
    gender: 'any',
    waitlist: 'on',
    'racket.format': 'doubles',
    'racket.courts': '1',
    'team.sides': '5v5',
    'team.courtSize': 'full',
    'golf.holes': '18',
    'golf.format': 'stroke_net',
    'golf.teeTimes': '1',
    'golf.groupSize': '4',
    'golf.useHandicaps': 'on',
    'golf.includesGreenFee': 'on',
  },
};

export default function OccasionScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ draftId?: string; occasion?: string; sport?: string }>();
  const parsedOccasion = EventOccasionSchema.safeParse(params.occasion);
  const occasion: EventOccasion = parsedOccasion.success ? parsedOccasion.data : 'party';

  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [title, setTitle] = useState('');
  const [values, setValues] = useState<Record<string, string>>(() => ({
    ...STARTING[occasion],
    ...(params.sport === undefined ? {} : { sport: params.sport }),
  }));
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // TASK-290: the court calendar's pick and the game's length (the web form's own pair).
  const [durationMin, setDurationMin] = useState(120);
  const [tagged, setTagged] = useState<TaggedPick | null>(null);

  useEffect(() => {
    if (params.draftId === undefined) return;
    void (async () => {
      setDraft(await eventDraft(params.draftId ?? '').catch(() => null));
    })();
  }, [params.draftId]);

  const set = (name: string) => (value: string) =>
    setValues((current) => ({ ...current, [name]: value }));
  const toggle = (name: string) => (on: boolean) =>
    setValues((current) => ({ ...current, [name]: on ? 'on' : '' }));
  const box = (name: string, label: string, extra: { hint?: string; numeric?: boolean } = {}) => (
    <Input
      label={label}
      value={values[name] ?? ''}
      onChangeText={set(name)}
      keyboardType={extra.numeric === true ? 'decimal-pad' : 'default'}
      error={errors[name]}
      {...(extra.hint === undefined ? {} : { hint: extra.hint })}
      testID={`occasion-${name}`}
    />
  );
  const flag = (name: string, label: string) => (
    <Switch
      label={label}
      checked={values[name] === 'on'}
      onChange={toggle(name)}
      testID={`occasion-${name}`}
    />
  );
  const choice = (name: string, label: string, options: readonly string[]) => (
    <Select
      label={label}
      options={optionsOf(options)}
      value={values[name] ?? ''}
      onChange={set(name)}
      testID={`occasion-${name}`}
    />
  );

  const venueTypeKey =
    occasion === 'game' && draft?.venueBusinessId != null
      ? venueTypeKeyOfSport(gameSportOf(values['sport']))
      : null;
  const picked =
    tagged !== null && tagged.venueTypeKey === venueTypeKey && tagged.durationMin === durationMin
      ? tagged
      : null;

  const create = useCallback(async (): Promise<void> => {
    if (draft === null) return;
    setBusy(true);
    setFailure(null);
    setErrors({});
    const digits = currencyDigits(draft.currency);
    const write = EventOccasionWriteSchema.safeParse({
      occasion,
      details: occasionDetailsFromForm(
        occasion,
        (name) => {
          const value = values[name]?.trim();
          return value === undefined || value.length === 0 ? undefined : value;
        },
        digits,
      ),
    });
    if (!write.success) {
      const found: Record<string, string> = {};
      for (const issue of write.error.issues) {
        const path = occasionFieldPath(issue.path.map(String).join('.'));
        found[path] ??= issue.message;
      }
      setErrors(found);
      setFailure('Check the highlighted details.');
      setBusy(false);
      return;
    }
    try {
      const created = await createEvent({
        type: 'meetup',
        title: title.trim(),
        draftId: draft.id,
      });
      // TASK-290: the courts picked ride to the hold section, which ticks them.
      const edit = {
        pathname: '/events/[eventId]/edit' as const,
        params: {
          eventId: created.id,
          ...(picked === null ? {} : { units: picked.pick.unitIds.join(',') }),
        },
      };
      try {
        // TASK-290: the calendar's start, the length and the venue's zone, as the web's create sets them.
        if (picked !== null) {
          await patchEvent(created.id, {
            startsAt: picked.pick.start,
            durationMin: picked.durationMin,
            timezone: picked.timezone,
          });
        }
        await setOccasion(created.id, write.data);
      } catch {
        // The Meetup exists: open it, and say the details are still to save.
        router.replace(edit);
        return;
      }
      // Replace: going back to a create screen that already created would make another.
      router.replace(edit);
    } catch (caught) {
      if (caught instanceof ApiError) setErrors(fieldErrorsOf(caught));
      setFailure(describeError(caught));
    } finally {
      setBusy(false);
    }
  }, [draft, occasion, picked, title, values]);

  const sport = gameSportOf(values['sport']);
  const family = sport === null ? null : sportFamilyOf(sport);
  const heading = occasion === 'party' ? 'Host a Party' : 'Get a Friendly Game Going';

  return (
    <Screen scroll insetBottom testID="occasion-screen">
      <ScreenHeader
        title={heading}
        subtitle="Set it up here; the date, invitations and the cost come next"
      />
      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        {failure === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            testID="occasion-error"
            style={{ ...theme.type.bodySm, color: theme.colors.danger }}
          >
            {failure}
          </Text>
        )}
        {draft === null && params.draftId !== undefined ? (
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            Loading the product…
          </Text>
        ) : null}

        <Input
          label={occasion === 'party' ? 'Party name' : 'Game name'}
          placeholder={occasion === 'party' ? 'Maya’s 30th' : 'Saturday doubles'}
          value={title}
          onChangeText={setTitle}
          maxLength={500}
          error={errors['title']}
          testID="occasion-title"
        />

        {occasion === 'party' ? (
          <>
            {choice('partyKind', 'What’s the occasion?', PARTY_KINDS)}
            {box('capacity', 'Most guests', {
              numeric: true,
              hint: 'Including you: you can invite one fewer. Leave empty for no limit.',
            })}
            {flag('waitlist', 'When it’s full, start a waitlist')}
            {box('plusOnesPerGuest', 'Plus-ones per guest', { numeric: true })}
            {flag('plusOneNamesRequired', 'Ask for each plus-one’s name')}
            {flag('guestApproval', 'I approve each RSVP')}
            {flag('allowMaybe', 'Let guests answer Maybe')}
            {choice('guestListVisibility', 'Who sees the guest list', GUEST_LIST_VISIBILITIES)}
            {box('rsvpCloseHours', 'RSVPs close (hours before)', { numeric: true })}
            {flag('addressGoingOnly', 'Show the address only to guests who said Going')}
            {flag('guestsCanInvite', 'Guests who are going can invite friends')}
            {values['guestsCanInvite'] === 'on'
              ? box('guestInviteMax', 'Friends each guest can invite', { numeric: true })
              : null}
            {box('dressCode', 'Dress code (optional)')}
            {box('bringList', 'What to bring (one per line)')}
            {flag('askDietary', 'Ask guests about dietary needs')}
            {flag('reminders', 'Remind guests before it starts')}
            {choice('payer', 'Who pays', PARTY_PAYERS)}
            {values['payer'] === 'chip_in'
              ? box('chipIn', `Chip-in per guest (${draft?.currency ?? ''})`, { numeric: true })
              : null}
            {box('note', 'Anything else guests should know (optional)')}
          </>
        ) : (
          <>
            {choice('sport', 'Sport', GAME_SPORTS)}
            {venueTypeKey === null || draft?.venueBusinessId == null ? null : (
              <>
                <Select
                  label="How long"
                  options={CALENDAR_DURATIONS.map((minutes) => ({
                    value: String(minutes),
                    label: `${String(minutes / 60)} h`,
                  }))}
                  value={String(durationMin)}
                  onChange={(value) => setDurationMin(Number(value))}
                  testID="occasion-durationMin"
                />
                <VenueCalendar
                  businessId={draft.venueBusinessId}
                  venueTypeKey={venueTypeKey}
                  durationMin={durationMin}
                  selected={picked?.pick ?? null}
                  onPick={(pick, timezone) => {
                    setTagged(pick === null ? null : { pick, timezone, venueTypeKey, durationMin });
                    // TASK-284's rule: the game's court count follows the courts picked.
                    if (pick !== null && family === 'racket') {
                      setValues((current) => ({
                        ...current,
                        'racket.courts': String(pick.unitIds.length),
                      }));
                    }
                  }}
                />
              </>
            )}
            {values['sport'] === 'other' ? box('sportName', 'Which sport?') : null}
            {box('playersMin', 'Fewest players', { numeric: true })}
            {box('playersMax', 'Most players', { numeric: true })}
            {choice('skill', 'Level', GAME_SKILLS)}
            {choice('gender', 'Who can play', GAME_GENDERS)}
            {flag('hostApproval', 'I approve each player')}
            {flag('waitlist', 'When it’s full, start a waitlist')}
            {flag('competitive', 'A competitive game (confirmed scores move ratings)')}
            {family === 'racket' ? (
              <>
                {choice('racket.format', 'Format', RACKET_FORMATS)}
                {choice('racket.scoring', 'Scoring', RACKET_SCORING)}
                {box('racket.courts', 'Courts', { numeric: true })}
              </>
            ) : null}
            {family === 'bowling' ? (
              <>
                {box('bowling.lanes', 'Lanes', { numeric: true })}
                {box('bowling.perLane', 'Bowlers a lane (up to 6)', { numeric: true })}
                {choice('bowling.format', 'Format', BOWLING_FORMATS)}
                {choice('bowling.length', 'Booked by', BOWLING_LENGTHS)}
                {values['bowling.length'] === 'hours'
                  ? box('bowling.hours', 'Hours', { numeric: true })
                  : box('bowling.games', 'Games', { numeric: true })}
                {flag('bowling.shoes', 'Shoe rental for everyone')}
                {flag('bowling.useHandicap', 'Play with handicaps (from each average)')}
              </>
            ) : null}
            {family === 'team' ? (
              <>
                {choice('team.sides', 'Team size', TEAM_SIDES)}
                {choice('team.courtSize', 'Court', TEAM_COURT_SIZES)}
              </>
            ) : null}
            {family === 'golf' ? (
              <>
                {choice('golf.holes', 'Holes', ['9', '18'])}
                {choice('golf.format', 'Format', GAME_GOLF_FORMATS)}
                {choice('golf.transport', 'Cart or walking', GOLF_TRANSPORT)}
                {box('golf.groupSize', 'Players per group', { numeric: true })}
                {flag('golf.useHandicaps', 'Use handicaps')}
                {flag('golf.pairWithStrangers', 'Short of four? Pair us with other golfers')}
                {flag('golf.includesGreenFee', 'The fee covers the green fee')}
                {flag('golf.includesCart', 'The fee covers a cart')}
              </>
            ) : null}
            {box('costPerPlayer', `Cost per player (${draft?.currency ?? ''}, optional)`, {
              numeric: true,
            })}
            {box('autoCancelHours', 'Call it off if short (hours before)', { numeric: true })}
            {box('bring', 'What to bring (optional)')}
            {box('note', 'Anything else players should know (optional)')}
          </>
        )}

        <Button
          fullWidth
          onPress={() => void create()}
          loading={busy}
          disabled={busy || draft === null || title.trim().length === 0}
          testID="occasion-submit"
        >
          {occasion === 'party' ? 'Create the party' : 'Create the game'}
        </Button>
      </View>
    </Screen>
  );
}

/** The chosen sport, or `null` for a box that names none. */
function gameSportOf(value: string | undefined): GameSport | null {
  return (GAME_SPORTS as readonly string[]).includes(value ?? '') ? (value as GameSport) : null;
}
