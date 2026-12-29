/**
 * The event form — `/events/:eventId/edit` (`EVT-3`, `EVT-4`, `EVT-5`,
 * `EVT-6`, `CS-1`..`CS-3`, `CS-7`).
 *
 * Parity with P52's `/events/:eventId/edit`, in the shape CLAUDE.md sets out
 * for it: **each section saves itself**. Details are a `PATCH`, the venue is a
 * `PATCH`, the Themes are a `PATCH`, a participant is a `POST` or a `DELETE`,
 * the cost share is a `PUT`, and the send is its own decision. One giant submit
 * would have to hold the whole form in memory across a screen that can be
 * backgrounded at any moment, and would make a refusal about one field look
 * like a refusal about all of them.
 *
 * ## Every option and every limit comes from the server
 *
 * The schemes are `GET /events/:id/cost-share/schemes` — already filtered by
 * `can()` and by the administrator's catalogue for **this** event, so a scheme
 * an operator turned off stops being offered here the same day it stops being
 * offered on the web. The percentage steps are `CostShareView.pctSteps`
 * (`costshare.pct_steps`). The caps are `GET /events/form-rules`. None of the
 * three has a default in this file.
 *
 * ## What still stops a send is a checklist, not a disabled button with no reason
 *
 * `sendReadiness` (contracts, shared with `apps/web`) names each missing piece.
 * The API refuses the same things; this only says which, so an organizer is not
 * left tapping a greyed-out button.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  allocateMinor,
  compactVenueDetails,
  currencyDigits,
  estimatePartsOf,
  estimateTotalMinor,
  EVENT_PARTICIPANT_STATUS_LABELS,
  isCostShareEventType,
  isOrganizerEvent,
  minorToMajorString,
  parseMajorToMinor,
  previewSharePcts,
  schemeInputs,
  sendReadiness,
  THEME_QUANTITY_MAX,
  themeQuantitiesOf,
  venueDetailsProblems,
  zonedLocalToIso,
  type CostShareRow,
  type CostShareScheme,
  type CostShareSchemeOption,
  type CostShareView,
  type EventFormRules,
  type EventParticipant,
  type EventVenueSetup,
  type EventView,
  type LocalDateTime,
  type ReadinessItem,
  type VenueDetailValue,
  type VenueType,
  EventParticipantWriteSchema,
  participantFieldErrors,
  type EventOccasion,
} from '@jeiger/contracts';
import { typedPhoneOf } from '@jeiger/contracts/phone';
import {
  Badge,
  Button,
  Card,
  CostShareTable,
  formatMoney,
  GlassSurface,
  Input,
  Radio,
  Select,
  Tag,
  useTheme,
} from '@jeiger/ui-native';

import { AiDescription } from '@/components/events/AiDescription';
import { AiPlanner } from '@/components/events/AiPlanner';
import { VenueDetailFields } from '@/components/events/VenueDetailFields';
import { VenueHoldSection } from '@/components/events/VenueHoldSection';
import { VenueWaitlistSection } from '@/components/events/VenueWaitlistSection';
import { VenueExtensionsSection } from '@/components/events/VenueExtensionsSection';
import { DateTimeField, localOf } from '@/components/forms/DateTimeField';
import { EntityPicker, type PickerOption } from '@/components/forms/EntityPicker';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { ApiError } from '@/lib/api/client';
import { describeError, fieldErrorsOf } from '@/lib/api/describe';
import { business, product, productSearch, venues, venueTypes } from '@/lib/api/discovery';
import * as events from '@/lib/api/events';
import { myFlagsOf } from '@/lib/api/flags';
import { useIdempotencyKey } from '@/lib/api/idempotency';
import { AI_PLAN_COPY } from '@/lib/ai/copy';
import { gate } from '@/lib/can';
import { eventKindLabel } from '@/lib/create-kind';
import { defaultPhoneCountry, phoneCountryOptions } from '@/lib/phone-country';
import {
  fieldErrorsByField,
  problemsByField,
  themesRuleText,
  venueResultHint,
  unitsText,
  withAnswer,
  type VenueDetailsDraft,
} from '@/lib/venue-details';

/** The device's zone, as the default for an event that has none yet. */
function deviceZone(): string {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
}

const READINESS_TEXT: Readonly<Record<Exclude<ReadinessItem, 'themes'>, string>> = {
  title: 'Give the event a title',
  startsAt: 'Pick a date and a start time',
  duration: 'Say how long it runs',
  timezone: 'Choose a time zone',
  participants: 'Invite somebody',
  dateInvitee: 'A Date Event takes exactly one invitee',
  scheme: 'Choose how the cost is shared',
  costShare: 'The cost share has something to fix',
  venuePayment: 'Pay the venue for the courts',
};

/** A checklist line; `themes` states the count, which is `event.min_theme_products`. */
function readinessText(item: ReadinessItem, minThemeProducts: number): string {
  return item === 'themes' ? themesRuleText(minThemeProducts) : READINESS_TEXT[item];
}

export default function EditEventScreen() {
  const theme = useTheme();
  const { eventId, units } = useLocalSearchParams<{ eventId: string; units?: string }>();
  // TASK-290: the courts the Game screen's calendar picked, ticked in the hold section.
  const picked = (units ?? '').split(',').filter((id) => id.length > 0);

  const [event, setEvent] = useState<EventView | null>(null);
  const [participants, setParticipants] = useState<readonly EventParticipant[]>([]);
  const [share, setShare] = useState<CostShareView | null>(null);
  const [schemes, setSchemes] = useState<readonly CostShareSchemeOption[]>([]);
  const [rules, setRules] = useState<EventFormRules | null>(null);
  // TASK-263: a party or a game names itself in the header.
  const [occasionKind, setOccasionKind] = useState<EventOccasion | null>(null);
  /**
   * TASK-240 (q1347): the active venue types while the `venue_types` flag is
   * on for this viewer, `null` while it is off — the venue filter and the
   * Venue details section are then not drawn at all (the flag's own rule).
   */
  const [types, setTypes] = useState<readonly VenueType[] | null>(null);
  /** TASK-241h: instant booking and the court payment, each behind its flag. */
  const [courtFlags, setCourtFlags] = useState({
    instant: false,
    payments: false,
    waitlist: false,
    extensions: false,
  });
  const [failure, setFailure] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  /*
   * `EVT-3`'s generation and §33's planner are one capability, resolved once
   * for the screen rather than by each control — `can.ts`'s client memoises,
   * but two components asking is still two renders of nothing.
   *
   * `allow` only, which is the web's decision too: the key is a **quota**, so
   * the `upgrade` outcome would draw "your plan does not include this" over a
   * monthly allowance somebody has simply spent.
   */
  const [allowAi, setAllowAi] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    if (eventId === undefined) return;

    /*
     * The event is the screen's subject and its failure is the screen's. The
     * four reads beside it each own one section, and a refusal of one — a
     * `can()` deny on the scheme list, say — must not blank the form somebody
     * is halfway through. So each degrades to its empty value and the first
     * message is shown once, above the sections that did load.
     */
    let first: string | null = null;
    const soften = async <T,>(read_: Promise<T>, fallback: T): Promise<T> =>
      read_.catch((caught: unknown) => {
        first ??= describeError(caught);
        return fallback;
      });

    try {
      const [next, people, terms, options, limits, flags, occasionRead] = await Promise.all([
        events.event(eventId),
        soften(events.participants(eventId), [] as readonly EventParticipant[]),
        soften(events.costShare(eventId), null),
        soften(events.schemes(eventId), [] as readonly CostShareSchemeOption[]),
        soften(events.formRules(), null),
        // Never throws: a flag that cannot be resolved is off.
        myFlagsOf([
          'venue_types',
          'venue_instant_book',
          'venue_facility_payment',
          'venue_external_booking',
          'venue_waitlist',
          'venue_session_extensions',
        ]),
        // Never fatal: no occasion (or no read) is a plain Meetup or Date.
        Promise.resolve()
          .then(async () => events.occasion(eventId))
          .catch(() => null),
      ]);
      const registry = flags.venue_types
        ? await soften(venueTypes(), [] as readonly VenueType[])
        : null;
      setEvent(next);
      setOccasionKind(next?.type === 'meetup' ? (occasionRead?.occasion ?? null) : null);
      setParticipants(people);
      setShare(terms);
      setSchemes(options);
      setRules(limits);
      setTypes(registry);
      setCourtFlags({
        // TASK-243g: the hold read also answers a venue that books on its own site.
        instant: flags.venue_instant_book || flags.venue_external_booking,
        payments: flags.venue_facility_payment,
        // TASK-243n: the lane waitlist waits for lanes the venue holds instantly.
        waitlist: flags.venue_waitlist && flags.venue_instant_book,
        // TASK-243r: extending the session of the event's accepted lane or court booking.
        extensions: flags.venue_session_extensions,
      });
      setFailure(first);
    } catch (caught) {
      setFailure(describeError(caught));
    } finally {
      setLoaded(true);
    }
  }, [eventId]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  useEffect(() => {
    void gate('event.ai_generate').then((outcome) => setAllowAi(outcome === 'allow'));
  }, []);

  if (!loaded) {
    return (
      <Screen testID="edit-event-screen">
        <ScreenHeader title="Event" />
        <Loading />
      </Screen>
    );
  }

  if (event === null) {
    return (
      <Screen testID="edit-event-screen">
        <ScreenHeader title="Event" />
        <ErrorState
          message={failure ?? 'That event could not be found.'}
          onRetry={() => void read()}
        />
      </Screen>
    );
  }

  // The form is the organizer's view; a viewer without `canEdit` gets the
  // public shape, which has no `state` and nothing to edit.
  if (!isOrganizerEvent(event)) {
    return (
      <Screen testID="edit-event-screen">
        <ScreenHeader title="Event" />
        <ErrorState
          message="Only the people who run this event can change it."
          onRetry={() => router.replace(`/events/${encodeURIComponent(event.id)}`)}
        />
      </Screen>
    );
  }

  const minThemeProducts = rules?.minThemeProducts ?? 0;
  const missing = sendReadiness(event, participants, share, minThemeProducts);
  const sendable = event.state === 'Draft' || event.state === 'PartiallyAccepted';

  return (
    <Screen scroll insetBottom testID="edit-event-screen">
      <ScreenHeader
        title={event.title ?? 'Untitled event'}
        subtitle={eventKindLabel(event.type, occasionKind)}
        right={<Badge state={event.state} size="sm" />}
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[6] }}>
        {failure === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            testID="edit-event-error"
            style={{ ...theme.type.bodySm, color: theme.colors.danger }}
          >
            {failure}
          </Text>
        )}

        {/* Keyed on the event, not re-seeded by an effect: React's own way of
            saying "this is a different event, start the fields again". A
            re-read of the *same* event keeps the key, so a background refresh
            never overwrites what is being typed. */}
        {allowAi ? (
          <Section title={AI_PLAN_COPY.title} testID="section-ai-plan">
            <AiPlanner
              eventId={event.id}
              partyNames={
                share === null
                  ? null
                  : Object.fromEntries(share.rows.map((row) => [row.party, row.name]))
              }
            />
          </Section>
        ) : null}

        <DetailsSection
          key={event.id}
          event={event}
          rules={rules}
          allowAi={allowAi}
          onSaved={read}
        />
        <VenueSection event={event} types={types} onSaved={read} />
        {/* Keyed on the venue: the choices are the venue's own types, so a
            different venue is a different form, read again. */}
        {types === null ? null : (
          <VenueDetailsSection
            key={event.venueBusinessId ?? 'no-venue'}
            eventId={event.id}
            hasVenue={event.venueBusinessId !== null}
            types={types}
          />
        )}
        {event.venueBusinessId === null || (!courtFlags.instant && !courtFlags.payments) ? null : (
          <VenueHoldSection
            key={event.venueBusinessId}
            eventId={event.id}
            venueBusinessId={event.venueBusinessId}
            instantOn={courtFlags.instant}
            paymentsOn={courtFlags.payments}
            locked={event.status !== 'draft' && event.status !== 'published'}
            picked={picked}
          />
        )}
        {event.venueBusinessId === null || !courtFlags.waitlist ? null : (
          <VenueWaitlistSection
            key={`waitlist-${event.venueBusinessId}`}
            eventId={event.id}
            locked={event.status !== 'draft' && event.status !== 'published'}
          />
        )}
        {event.venueBusinessId === null || !courtFlags.extensions ? null : (
          <VenueExtensionsSection key={`extensions-${event.venueBusinessId}`} eventId={event.id} />
        )}
        <ThemesSection
          event={event}
          rules={rules}
          quantities={share === null ? null : themeQuantitiesOf(share.estimate.lines)}
          onSaved={read}
        />
        <ParticipantsSection
          eventId={event.id}
          participants={participants}
          max={rules?.maxParticipants ?? null}
          onSaved={read}
        />
        {/* Keyed on the parties, not on a value its own save changes: adding or
            removing a participant is a different table, and a percentage the
            organizer is typing must survive the re-read that follows a save of
            some other section. */}
        {share === null ? null : (
          <CostShareSection
            key={share.rows.map((row) => row.party).join('|')}
            eventId={event.id}
            eventType={event.type === 'date' ? 'date' : 'meetup'}
            view={share}
            options={schemes}
            onSaved={read}
          />
        )}

        {sendable ? (
          <SendSection
            eventId={event.id}
            eventType={event.type === 'date' ? 'date' : 'meetup'}
            missing={missing}
            minThemeProducts={minThemeProducts}
          />
        ) : (
          <GlassSurface>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              Invitations have been sent. Watch the answers on the Responses screen.
            </Text>
          </GlassSurface>
        )}

        <Button
          variant="secondary"
          fullWidth
          onPress={() => router.push(`/events/${encodeURIComponent(event.id)}/responses`)}
          testID="edit-open-responses"
        >
          Responses
        </Button>
      </View>
    </Screen>
  );
}

/* ---------------------------------------------------------------- sections */

function Section({
  title,
  children,
  testID,
}: {
  title: string;
  children: React.ReactNode;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space[3] }} testID={testID}>
      <Text
        accessibilityRole="header"
        style={{ ...theme.type.label, color: theme.colors.foreground }}
      >
        {title}
      </Text>
      {children}
    </View>
  );
}

function DetailsSection({
  event,
  rules,
  allowAi,
  onSaved,
}: {
  event: EventView;
  rules: EventFormRules | null;
  allowAi: boolean;
  onSaved: () => Promise<void>;
}) {
  const theme = useTheme();
  const zone = event.timezone ?? deviceZone();
  const [title, setTitle] = useState(event.title ?? '');
  const [description, setDescription] = useState(event.description ?? '');
  const [duration, setDuration] = useState(String(event.durationMin ?? 120));
  const [when, setWhen] = useState<LocalDateTime | null>(() => localOf(event.startsAt, zone));
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = useCallback(async (): Promise<void> => {
    setBusy(true);
    setFailure(null);
    setFieldErrors({});

    const minutes = Number(duration);
    if (!Number.isInteger(minutes) || minutes <= 0) {
      setBusy(false);
      setFieldErrors({ durationMin: 'Give a whole number of minutes.' });
      return;
    }

    let startsAt: string | undefined;
    if (when !== null) {
      startsAt = zonedLocalToIso(when, zone);
      if (startsAt === undefined) {
        setBusy(false);
        setFieldErrors({ startsAt: 'That date and time is not valid.' });
        return;
      }
    }

    try {
      await events.patchEvent(event.id, {
        title: title.trim(),
        description: description.trim().length === 0 ? null : description,
        ...(startsAt === undefined ? {} : { startsAt }),
        durationMin: minutes,
        timezone: zone,
      });
      await onSaved();
    } catch (caught) {
      if (caught instanceof ApiError) setFieldErrors(fieldErrorsOf(caught));
      setFailure(describeError(caught));
    } finally {
      setBusy(false);
    }
  }, [description, duration, event.id, onSaved, title, when, zone]);

  return (
    <Section title="Details" testID="section-details">
      <Input
        label="Title"
        value={title}
        onChangeText={setTitle}
        maxLength={rules?.titleMaxLength}
        error={fieldErrors['title']}
        testID="details-title"
      />
      <Input
        label="Description"
        value={description}
        onChangeText={setDescription}
        multiline
        numberOfLines={4}
        maxLength={rules?.descriptionMaxLength}
        error={fieldErrors['description']}
        testID="details-description"
      />
      {/* Beside the field it fills, and above Save: what comes back is a
          draft in the box, which the organizer reads and then saves. */}
      {allowAi ? <AiDescription onDraft={setDescription} /> : null}
      <DateTimeField
        label="Starts"
        value={when}
        zone={zone}
        onChange={setWhen}
        error={fieldErrors['startsAt']}
        testID="details-when"
      />
      <Input
        label="Runs for (minutes)"
        value={duration}
        onChangeText={setDuration}
        keyboardType="number-pad"
        mono
        error={fieldErrors['durationMin']}
        testID="details-duration"
      />
      {failure === null ? null : (
        <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>{failure}</Text>
      )}
      <Button onPress={() => void save()} loading={busy} disabled={busy} testID="details-save">
        Save details
      </Button>
    </Section>
  );
}

function VenueSection({
  event,
  types,
  onSaved,
}: {
  event: EventView;
  /** The venue types to filter by; `null` while the `venue_types` flag is off. */
  types: readonly VenueType[] | null;
  onSaved: () => Promise<void>;
}) {
  const theme = useTheme();
  const [selected, setSelected] = useState<readonly PickerOption[]>([]);
  /** TASK-240: only venues offering this venue type; `null` is any venue. */
  const [typeFilter, setTypeFilter] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /*
   * Seeded from the event, because the picker's value is what gets *written*:
   * a save sends `venueBusinessId: next[0]?.id ?? null`, so starting empty
   * would make the next Theme edit clear a venue nobody touched.
   */
  useEffect(() => {
    if (event.venueBusinessId === null) return;
    const venueId = event.venueBusinessId;
    void (async () => {
      const found = await business(venueId).catch(() => null);
      // The id as the label if the listing cannot be read: the chip is then
      // less useful and the value it carries is still the right one.
      setSelected([{ id: venueId, label: found?.name ?? venueId }]);
    })();
  }, [event.venueBusinessId]);

  /*
   * A new filter is a new function, so the picker searches the term again —
   * `EntityPicker` re-runs when its `search` changes.
   */
  const filtering = types !== null;
  const search = useCallback(
    async (term: string): Promise<readonly PickerOption[]> => {
      const page = await venues({
        q: term,
        ...(filtering && typeFilter !== null ? { venueTypeId: typeFilter } : {}),
      });
      return page.items.map((venue) => ({
        id: venue.id,
        label: venue.name,
        // TASK-241h: the types, the tier and "Location only", as the web picker shows them.
        hint: venueResultHint(venue, filtering),
      }));
    },
    [filtering, typeFilter],
  );

  const save = useCallback(
    async (next: readonly PickerOption[]): Promise<void> => {
      setSelected(next);
      setBusy(true);
      setFailure(null);
      try {
        // An empty selection clears the venue: `null` is "no venue", which is
        // not the same as leaving the key out.
        await events.patchEvent(event.id, { venueBusinessId: next[0]?.id ?? null });
        await onSaved();
      } catch (caught) {
        setFailure(describeError(caught));
      } finally {
        setBusy(false);
      }
    },
    [event.id, onSaved],
  );

  return (
    <Section title="Venue" testID="section-venue">
      {types === null || types.length === 0 ? null : (
        <View style={{ gap: theme.space[2] }} testID="venue-type-filter">
          <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
            Kind of place
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
            <Tag
              size="sm"
              selected={typeFilter === null}
              onToggle={() => setTypeFilter(null)}
              accessibilityLabel="Any kind of place"
              testID="venue-type-filter-any"
            >
              Any
            </Tag>
            {types.map((type) => (
              <Tag
                key={type.id}
                size="sm"
                selected={typeFilter === type.id}
                // Pressing the chosen type again goes back to any.
                onToggle={(on) => setTypeFilter(on ? type.id : null)}
                accessibilityLabel={`Only venues with a ${type.name}`}
                testID={`venue-type-filter-${type.id}`}
              >
                {type.name}
              </Tag>
            ))}
          </View>
        </View>
      )}
      <EntityPicker
        label="Where"
        placeholder="Search venues"
        selected={selected}
        max={1}
        onChange={(next) => void save(next)}
        search={search}
        error={failure ?? undefined}
        testID="venue-picker"
      />
      {event.venueBusinessId === null ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          No venue bound yet.
        </Text>
      ) : (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          {busy ? 'Saving…' : 'A venue is bound. The business is asked when the event confirms.'}
        </Text>
      )}
    </Section>
  );
}

/**
 * TASK-240 (`EVT-21`, q1347): what kind of place the event is held in and what
 * it needs there — two courts, doubles, round robin.
 *
 * Its own save (`PUT /events/:id/venue-setup`), like every section. The
 * choices are the API's: the venue's own types with a venue bound, every
 * active type without one. The fields are the chosen type's `eventFields`
 * from the registry, drawn by `VenueDetailFields`, checked here with
 * `venueDetailsProblems` before anything is sent and by the API after.
 */
function VenueDetailsSection({
  eventId,
  hasVenue,
  types,
}: {
  eventId: string;
  hasVenue: boolean;
  types: readonly VenueType[];
}) {
  const theme = useTheme();
  const [setup, setSetup] = useState<EventVenueSetup | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [typeId, setTypeId] = useState<string | null>(null);
  const [details, setDetails] = useState<VenueDetailsDraft>({});
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** Take what the API answered: the saved type, or the only choice there is. */
  const adopt = useCallback((found: EventVenueSetup | null): void => {
    setSetup(found);
    const only = found?.choices.length === 1 ? (found.choices[0]?.id ?? null) : null;
    setTypeId(found?.venueTypeId ?? only);
    setDetails(found?.details ?? {});
    setErrors({});
  }, []);

  useEffect(() => {
    let live = true;
    const start = async (): Promise<void> => {
      try {
        const found = await events.venueSetup(eventId);
        if (live) adopt(found);
      } catch (caught) {
        if (live) setFailure(describeError(caught));
      } finally {
        if (live) setLoaded(true);
      }
    };
    void start();
    return () => {
      live = false;
    };
  }, [adopt, eventId]);

  /*
   * The registry's definition first, because the API checks answers against
   * today's type; the one the setup was read with only if the registry no
   * longer lists it.
   */
  const fields =
    typeId === null
      ? []
      : (types.find((type) => type.id === typeId)?.eventFields ??
        (setup?.type?.id === typeId ? setup.type.eventFields : []));

  const choose = (next: string): void => {
    setTypeId(next);
    // Answers belong to a type: another type starts empty, the saved one comes back.
    setDetails(next === setup?.venueTypeId ? setup.details : {});
    setErrors({});
    setNotice(null);
  };

  const answer = (key: string, value: VenueDetailValue | undefined): void => {
    setDetails((previous) => withAnswer(previous, key, value));
    setNotice(null);
  };

  const write = async (venueTypeId: string | null): Promise<void> => {
    setFailure(null);
    setNotice(null);
    if (venueTypeId !== null) {
      const problems = venueDetailsProblems(fields, details);
      if (problems.length > 0) {
        setErrors(problemsByField(problems));
        setFailure('Some answers need another look.');
        return;
      }
    }
    setBusy(true);
    try {
      const saved = await events.setVenueSetup(eventId, {
        venueTypeId,
        details: venueTypeId === null ? {} : compactVenueDetails(details),
      });
      adopt(saved);
      setNotice(venueTypeId === null ? 'Venue details cleared.' : 'Venue details saved.');
    } catch (caught) {
      if (caught instanceof ApiError) setErrors(fieldErrorsByField(fieldErrorsOf(caught)));
      setFailure(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  const choices = setup?.choices ?? [];

  return (
    <Section title="Venue details" testID="section-venue-details">
      {!loaded ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          Loading…
        </Text>
      ) : choices.length === 0 ? (
        <Text
          style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}
          testID="venue-details-none"
        >
          {hasVenue
            ? 'This venue has not listed what kind of place it is yet.'
            : 'No kinds of place are available yet.'}
        </Text>
      ) : (
        <>
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            {hasVenue
              ? 'What you need at the venue. It sees these with the booking request.'
              : 'What kind of place this is, and what the event needs there.'}
          </Text>
          <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
            Kind of place (required)
          </Text>
          <Radio
            label="Kind of place"
            value={typeId ?? undefined}
            onChange={choose}
            options={choices.map((choice) => ({
              value: choice.id,
              label: choice.name,
              disabled: busy,
              ...(hasVenue && choice.units > 0 ? { description: `${unitsText(choice)} here` } : {}),
            }))}
            testID="venue-details-type"
          />
          {errors['venueTypeId'] === undefined ? null : (
            <Text
              accessibilityRole="alert"
              style={{ ...theme.type.caption, color: theme.colors.danger }}
              testID="venue-details-type-error"
            >
              {errors['venueTypeId']}
            </Text>
          )}
          <VenueDetailFields
            fields={fields}
            details={details}
            errors={errors}
            onChange={answer}
            disabled={busy}
          />
          {failure === null ? null : (
            <Text
              accessibilityLiveRegion="polite"
              style={{ ...theme.type.caption, color: theme.colors.danger }}
              testID="venue-details-failure"
            >
              {failure}
            </Text>
          )}
          {notice === null ? null : (
            <Text
              accessibilityLiveRegion="polite"
              style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
              testID="venue-details-notice"
            >
              {notice}
            </Text>
          )}
          <Button
            onPress={() => void write(typeId)}
            loading={busy}
            disabled={busy || typeId === null}
            testID="venue-details-save"
          >
            Save venue details
          </Button>
          {(setup?.venueTypeId ?? null) === null ? null : (
            <Button
              variant="ghost"
              onPress={() => void write(null)}
              disabled={busy}
              testID="venue-details-clear"
            >
              Clear venue details
            </Button>
          )}
        </>
      )}
      {!loaded || choices.length > 0 || failure === null ? null : (
        <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>{failure}</Text>
      )}
    </Section>
  );
}

function ThemesSection({
  event,
  rules,
  quantities,
  onSaved,
}: {
  event: EventView;
  rules: EventFormRules | null;
  /**
   * TASK-230 (PRD §12 q1343): each product's quantity, read off the cost
   * share's estimate. `null` on an event with no cost share: no steppers.
   */
  quantities: ReadonlyMap<string, number> | null;
  onSaved: () => Promise<void>;
}) {
  const theme = useTheme();
  const minThemes = rules?.minThemeProducts ?? 0;
  const [selected, setSelected] = useState<readonly PickerOption[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [counting, setCounting] = useState<string | null>(null);
  /** What a press asked for, shown until the re-read answers. */
  const [asked, setAsked] = useState<Readonly<Record<string, number>>>({});

  /*
   * A press saves at once (`PATCH themeQuantities`) and re-reads the screen,
   * so the cost section's total and shares follow without a Save button.
   */
  const count = useCallback(
    async (productId: string, quantity: number): Promise<void> => {
      if (quantity < 1 || quantity > THEME_QUANTITY_MAX) return;
      setAsked((previous) => ({ ...previous, [productId]: quantity }));
      setCounting(productId);
      setFailure(null);
      try {
        await events.patchEvent(event.id, { themeQuantities: [{ productId, quantity }] });
        await onSaved();
      } catch (caught) {
        setFailure(describeError(caught));
      } finally {
        setAsked((previous) => {
          const { [productId]: _done, ...rest } = previous;
          return rest;
        });
        setCounting(null);
      }
    },
    [event.id, onSaved],
  );

  /*
   * Seeded from the event, for the reason the venue is: a save sends the whole
   * list, so a picker that started empty would drop every Theme already on the
   * event the moment a second one was added.
   */
  const themeIds = event.themeProductIds.join(',');
  useEffect(() => {
    if (themeIds.length === 0) return;
    void (async () => {
      const ids = themeIds.split(',');
      const rows = await Promise.all(
        ids.map(async (id) => {
          const found = await product(id).catch(() => null);
          return { id, label: found?.name ?? id };
        }),
      );
      setSelected(rows);
    })();
  }, [themeIds]);

  const search = useCallback(async (term: string): Promise<readonly PickerOption[]> => {
    const page = await productSearch({ q: term, limit: 20 });
    return page.items.map((row) => ({ id: row.id, label: row.name }));
  }, []);

  const save = useCallback(
    async (next: readonly PickerOption[]): Promise<void> => {
      setSelected(next);
      setFailure(null);
      try {
        await events.patchEvent(event.id, { themeProductIds: next.map((entry) => entry.id) });
        await onSaved();
      } catch (caught) {
        setFailure(describeError(caught));
      }
    },
    [event.id, onSaved],
  );

  return (
    <Section title="Themes" testID="section-themes">
      <EntityPicker
        label={`Products (${String(event.themeProductIds.length)} on the event)`}
        placeholder="Search products"
        selected={selected}
        // The cap is the config row the API resolves, never a number here.
        max={rules?.maxThemeProducts ?? 1}
        onChange={(next) => void save(next)}
        search={search}
        error={failure ?? undefined}
        testID="theme-picker"
      />
      {/* TASK-240 (q1347): `event.min_theme_products`, below which Send is refused. */}
      {minThemes > 0 && isCostShareEventType(event.type) ? (
        <Text
          style={{
            ...theme.type.caption,
            color:
              event.themeProductIds.length < minThemes
                ? theme.colors.danger
                : theme.colors.foregroundSubtle,
          }}
          testID="theme-minimum"
        >
          {`${themesRuleText(minThemes)} before the invitations are sent.`}
        </Text>
      ) : null}
      {quantities === null
        ? null
        : selected.map((entry) => {
            const quantity = asked[entry.id] ?? quantities.get(entry.id) ?? 1;
            return (
              <View
                key={entry.id}
                style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
                testID={`theme-quantity-${entry.id}`}
              >
                <Text
                  numberOfLines={1}
                  style={{ ...theme.type.bodySm, color: theme.colors.foreground, flex: 1 }}
                >
                  {entry.label}
                </Text>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={counting !== null || quantity <= 1}
                  onPress={() => void count(entry.id, quantity - 1)}
                  accessibilityLabel={`One fewer ${entry.label}`}
                  testID={`theme-quantity-less-${entry.id}`}
                >
                  −
                </Button>
                <Text
                  accessibilityLabel={`${String(quantity)} of ${entry.label}`}
                  style={{ ...theme.type.mono, color: theme.colors.foreground, minWidth: 28 }}
                  testID={`theme-quantity-value-${entry.id}`}
                >
                  {String(quantity)}
                </Text>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={counting !== null || quantity >= THEME_QUANTITY_MAX}
                  onPress={() => void count(entry.id, quantity + 1)}
                  accessibilityLabel={`One more ${entry.label}`}
                  testID={`theme-quantity-more-${entry.id}`}
                >
                  +
                </Button>
              </View>
            );
          })}
    </Section>
  );
}

function ParticipantsSection({
  eventId,
  participants,
  max,
  onSaved,
}: {
  eventId: string;
  participants: readonly EventParticipant[];
  max: number | null;
  onSaved: () => Promise<void>;
}) {
  const theme = useTheme();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  // TASK-228 · PRD §12 q1236: the web's picker beside the phone box. `''` is
  // "none: the number starts with +"; `undefined` until the default arrives.
  const [country, setCountry] = useState<string | undefined>(undefined);
  const countryOptions = useMemo(
    () => [{ value: '', label: 'None: the number starts with +' }, ...phoneCountryOptions()],
    [],
  );
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const start = async (): Promise<void> => {
      const found = await defaultPhoneCountry();
      // A pick made while the default was being read is kept.
      if (live && found !== undefined) setCountry((picked) => picked ?? found);
    };
    void start();
    return () => {
      live = false;
    };
  }, []);

  const add = useCallback(async (): Promise<void> => {
    setFailure(null);
    setFieldErrors({});
    // TASK-228: read the row as the web does before anything is sent — the
    // email trimmed, the phone read for the chosen country into E.164 — so a
    // number typed as dialled at home is not refused as "not well formed".
    const typedEmail = email.trim();
    const typedPhone = typedPhoneOf(phone, country === '' ? undefined : country);
    const parsed = EventParticipantWriteSchema.safeParse({
      name: name.trim(),
      ...(typedEmail.length === 0 ? {} : { email: typedEmail }),
      ...(typedPhone === undefined ? {} : { phone: typedPhone }),
    });
    if (!parsed.success) {
      setFieldErrors(
        Object.fromEntries(
          participantFieldErrors(parsed.error).map((problem) => [problem.path, problem.message]),
        ),
      );
      setFailure('That person could not be added. Check the highlighted boxes.');
      return;
    }
    setBusy(true);
    try {
      await events.addParticipant(eventId, parsed.data);
      setName('');
      setEmail('');
      setPhone('');
      await onSaved();
    } catch (caught) {
      if (caught instanceof ApiError) setFieldErrors(fieldErrorsOf(caught));
      setFailure(describeError(caught));
    } finally {
      setBusy(false);
    }
  }, [country, email, eventId, name, onSaved, phone]);

  const remove = useCallback(
    async (participantId: string): Promise<void> => {
      setFailure(null);
      try {
        await events.removeParticipant(eventId, participantId);
        await onSaved();
      } catch (caught) {
        setFailure(describeError(caught));
      }
    },
    [eventId, onSaved],
  );

  return (
    <Section title="Who is invited" testID="section-participants">
      {participants.map((participant) => (
        <Card variant="glass" key={participant.id} testID={`participant-row-${participant.id}`}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[3] }}>
            <View style={{ flex: 1 }}>
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                {participant.name}
              </Text>
              <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                {EVENT_PARTICIPANT_STATUS_LABELS[participant.status]}
              </Text>
            </View>
            <Button
              variant="ghost"
              size="sm"
              onPress={() => void remove(participant.id)}
              accessibilityLabel={`Remove ${participant.name}`}
              testID={`remove-participant-${participant.id}`}
            >
              Remove
            </Button>
          </View>
        </Card>
      ))}

      {max !== null && participants.length >= max ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          {`That is the most this event may invite (${String(max)}).`}
        </Text>
      ) : (
        <>
          <Input
            label="Name"
            value={name}
            onChangeText={setName}
            error={fieldErrors['name']}
            testID="participant-name"
          />
          <Input
            label="Email"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            error={fieldErrors['email']}
            testID="participant-email"
          />
          <Select
            label="Phone country"
            options={countryOptions}
            value={country ?? ''}
            onChange={setCountry}
            testID="participant-phone-country"
          />
          <Input
            label="Phone"
            value={phone}
            onChangeText={setPhone}
            keyboardType="phone-pad"
            hint="An address or a number — one of the two"
            error={fieldErrors['phone']}
            testID="participant-phone"
          />
          {failure === null ? null : (
            <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>{failure}</Text>
          )}
          <Button
            variant="secondary"
            onPress={() => void add()}
            loading={busy}
            disabled={busy || name.trim().length === 0}
            testID="participant-add"
          >
            Add
          </Button>
        </>
      )}
    </Section>
  );
}

function CostShareSection({
  eventId,
  eventType,
  view,
  options,
  onSaved,
}: {
  eventId: string;
  eventType: 'meetup' | 'date';
  view: CostShareView;
  options: readonly CostShareSchemeOption[];
  onSaved: () => Promise<void>;
}) {
  const theme = useTheme();
  const digits = currencyDigits(view.estimate.currency);
  const [scheme, setScheme] = useState<CostShareScheme | null>(view.scheme);
  /*
   * TASK-230 (PRD §12 q1343): the organizer's other costs, added to the venue
   * and the Theme products. The override from before replaced the whole
   * total; this screen no longer offers it, and a save clears one.
   */
  const [otherCost, setOtherCost] = useState(() =>
    view.estimate.otherCostMinor === null
      ? ''
      : minorToMajorString(view.estimate.otherCostMinor, digits),
  );
  const [rows, setRows] = useState<readonly CostShareRow[]>(() =>
    view.rows.map((row) => ({
      id: row.party,
      name: row.name,
      role: row.role,
      // `null` under the RPS Challenge, where the table renders the scheme's own
      // "decided by the game" line rather than a share.
      percent: row.pct ?? 0,
    })),
  );
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const inputs = schemeInputs(scheme);

  /** The other costs as typed; `undefined` when the box cannot be read. */
  const otherTyped =
    otherCost.trim().length === 0 ? null : (parseMajorToMinor(otherCost, digits) ?? undefined);
  const parts = estimatePartsOf(view.estimate.lines);
  const total = estimateTotalMinor(view.estimate.computedMinor, otherTyped ?? null);
  /*
   * The scheme's percentages and the exact cents, drawn as soon as it is
   * chosen — the engine's own split (`apportion`) and rounding
   * (`allocateMinor`), so Equal shows every share before Save.
   */
  const pctsNow =
    scheme === null
      ? null
      : previewSharePcts(
          scheme,
          rows.length,
          rows.map((row) => row.percent),
        );
  const shownRows =
    scheme === 'CUSTOM' || pctsNow === null
      ? rows
      : rows.map((row, index) => ({ ...row, percent: pctsNow[index] ?? 0 }));
  const amounts = pctsNow === null ? undefined : allocateMinor(total, pctsNow);
  const money = (minor: number): string => formatMoney(minor, view.estimate.currency);

  // A plain function: the React Compiler memoizes what is worth it here.
  const save = async (): Promise<void> => {
    if (scheme === null) {
      setFieldErrors({ scheme: 'Choose a scheme.' });
      return;
    }
    setBusy(true);
    setFailure(null);
    setFieldErrors({});

    if (inputs.override && otherTyped === undefined) {
      setBusy(false);
      setFieldErrors({ otherCostMinor: 'Enter an amount, like 25 or 25.50, or leave it empty.' });
      return;
    }

    try {
      await events.setCostShare(eventId, {
        eventType,
        scheme,
        ...(inputs.percentages
          ? { shares: rows.map((row) => ({ party: row.id, pct: row.percent })) }
          : {}),
        ...(inputs.override
          ? { otherCostMinor: otherTyped ?? null, estimatedCostOverrideMinor: null }
          : {}),
      });
      await onSaved();
    } catch (caught) {
      const placed = events.costShareFieldErrors(caught);
      if (placed !== null) setFieldErrors(placed);
      setFailure(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Sharing the cost" testID="section-cost-share">
      {options.length === 0 ? (
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          No scheme is available to you on this event.
        </Text>
      ) : (
        <Radio<CostShareScheme>
          label="How is the cost shared?"
          // Exactly the options the server offered for this event.
          options={options.map((option) => ({ value: option.code, label: option.label }))}
          value={scheme ?? undefined}
          onChange={setScheme}
          testID="cost-share-scheme"
        />
      )}

      {fieldErrors['scheme'] === undefined ? null : (
        <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>
          {fieldErrors['scheme']}
        </Text>
      )}

      {inputs.override ? (
        <Input
          label={`Other costs (${view.estimate.currency})`}
          value={otherCost}
          onChangeText={setOtherCost}
          keyboardType="decimal-pad"
          mono
          hint="Anything beyond the venue and the products, like transport or a cake. Added to the total."
          error={
            otherTyped === undefined
              ? 'Enter an amount, like 25 or 25.50, or leave it empty.'
              : fieldErrors['otherCostMinor']
          }
          testID="cost-share-other"
        />
      ) : null}

      {inputs.estimate ? (
        <View style={{ gap: theme.space[1] }} testID="cost-share-estimate">
          {(
            [
              ['Venue', parts.venueMinor, 'cost-share-venue'],
              ['Products', parts.productsMinor, 'cost-share-products'],
              ...(inputs.override
                ? ([['Other costs', otherTyped ?? 0, 'cost-share-other-part']] as const)
                : []),
            ] as const
          ).map(([label, minor, id]) => (
            <View key={id} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {label}
              </Text>
              <Text style={{ ...theme.type.mono, color: theme.colors.foreground }} testID={id}>
                {money(minor)}
              </Text>
            </View>
          ))}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text
              style={{
                ...theme.type.bodySm,
                fontFamily: theme.fonts.body.semibold,
                color: theme.colors.foreground,
              }}
            >
              Estimated total
            </Text>
            <Text
              style={{ ...theme.type.mono, color: theme.colors.foreground }}
              testID="cost-share-estimated-total"
            >
              {money(inputs.override ? total : view.estimate.computedMinor)}
            </Text>
          </View>
          {view.estimate.complete ? null : (
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
              Some prices could not be included, so the estimate may be low.
            </Text>
          )}
        </View>
      ) : null}

      {inputs.table && scheme !== null ? (
        <CostShareTable
          rows={shownRows}
          totalMinor={total}
          {...(amounts === undefined ? {} : { amountsMinor: amounts })}
          currency={view.estimate.currency}
          scheme={scheme}
          editable={inputs.percentages}
          percentSteps={view.pctSteps}
          onChange={setRows}
          testID="cost-share-table"
        />
      ) : null}

      {view.errors.map((error) => (
        <Text
          key={`${error.field}:${error.code}`}
          style={{ ...theme.type.caption, color: theme.colors.danger }}
        >
          {error.message}
        </Text>
      ))}

      {failure === null ? null : (
        <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>{failure}</Text>
      )}

      <Button onPress={() => void save()} loading={busy} disabled={busy} testID="cost-share-save">
        Save the split
      </Button>
    </Section>
  );
}

function SendSection({
  eventId,
  eventType,
  missing,
  minThemeProducts,
}: {
  eventId: string;
  eventType: 'meetup' | 'date';
  missing: readonly ReadinessItem[];
  minThemeProducts: number;
}) {
  const theme = useTheme();
  const keyFor = useIdempotencyKey();
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const send = useCallback(async (): Promise<void> => {
    setBusy(true);
    setFailure(null);
    // One key for this send, reused if it has to be retried: it mints
    // single-use links and mails them, and twice is two sets of invitations.
    const key = keyFor('send');
    try {
      const current = await events.event(eventId);
      if (current !== null && current.status === 'draft') await events.publishEvent(eventId);
      await events.sendInvitations(eventId, eventType, key);
      // The section that sends is gone once the event is Sent, so this screen
      // navigates rather than waiting to re-render itself away.
      router.replace(`/events/${encodeURIComponent(eventId)}/responses`);
    } catch (caught) {
      setFailure(describeError(caught));
    } finally {
      setBusy(false);
    }
  }, [eventId, eventType, keyFor]);

  const confirm = useCallback(() => {
    Alert.alert(
      'Send the invitations?',
      'Everybody on the list gets a link that works once. You cannot un-send them.',
      [
        { text: 'Not yet', style: 'cancel' },
        { text: 'Send', onPress: () => void send() },
      ],
    );
  }, [send]);

  return (
    <Section title="Send" testID="section-send">
      {missing.length === 0 ? (
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          Everything the invitation needs is here.
        </Text>
      ) : (
        <View style={{ gap: theme.space[1] }}>
          {missing.map((item) => (
            <Text
              key={item}
              testID={`readiness-${item}`}
              style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
            >
              {`• ${readinessText(item, minThemeProducts)}`}
            </Text>
          ))}
        </View>
      )}

      {failure === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.caption, color: theme.colors.danger }}
        >
          {failure}
        </Text>
      )}

      <Button
        fullWidth
        onPress={confirm}
        loading={busy}
        disabled={busy || missing.length > 0}
        testID="send-invitations"
      >
        Send invitations
      </Button>
    </Section>
  );
}
