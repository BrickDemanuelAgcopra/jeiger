/**
 * `/events/:eventId/edit` — the event form (P52 · `EVT-3`..`EVT-8`, `CS-1`..`CS-3`;
 * feature map §11 "Create", §12 "Select in dropdown").
 *
 * Only for somebody who may change the event: the page renders from the
 * organizer view `GET /events/:id` sends an editor, and anybody else is a 404 —
 * the same answer the API gives about an event they cannot see.
 *
 * ## Six sections, each saving itself
 *
 * Details, Venue, Theme, Participants, Cost sharing, Send. Each is its own
 * form over its own route, so a refusal lands beside what caused it and a
 * saved section stays saved while another is corrected — which is what "draft
 * save" is: nothing on this page is lost by leaving it.
 *
 * ## What locks, and when
 *
 * PDD §8.1: once invitations are sent the terms are the negotiation's
 * (`state !== 'Draft'`), so venue, Theme, participants and cost inputs are
 * read-only and Send is gone; the details stay editable while the event is a
 * draft or published, as the API allows.
 *
 * ## What `can()` hides
 *
 * Online and hybrid formats, repeating, and the AI description button are each
 * drawn only when their key allows (`event.online`, `event.hybrid`,
 * `event.recurring`, `event.ai_generate`). Every one of them ships behind a
 * flag seeded off, so on a fresh deployment the form shows none of them — the
 * guard would refuse them anyway.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getLocale, getTimeZone, getTranslations } from 'next-intl/server';
import { Badge, Icon } from '@jeiger/ui';
import {
  EVENT_STATE_LABELS,
  createKindOf,
  eventTypeTakesRsvps,
  isCostShareEventType,
  isOrganizerEvent,
  participantCapFor,
  themeQuantitiesOf,
  type EventVenueSetup,
  type VenueType,
} from '@jeiger/contracts';

import { AiPlanner } from '@/components/events/ai-planner';
import { CostShareForm } from '@/components/events/cost-share-form';
import { EventKindBadge } from '@/components/events/event-kind-badge';
import { OccasionSummary } from '@/components/events/occasion-summary';
import { VisibilityForm } from '@/components/events/visibility-form';
import { DetailsForm } from '@/components/events/details-form';
import { Section } from '@/components/events/event-fields';
import { RegistrationFormBuilder } from '@/components/events/registration-form-builder';
import { RsvpSettingsForm } from '@/components/events/rsvp-settings-form';
import { eventAnswersExportHref } from '@/lib/registration-answers';
import { OrganizerActions, SendPanel } from '@/components/events/organizer-actions';
import { CohostsForm } from '@/components/events/cohosts-form';
import { InvitationStyleForm } from '@/components/events/style/invitation-style-form';
import { ParticipantsForm } from '@/components/events/participants-form';
import { ThemePicker } from '@/components/events/theme-picker';
import { SectionGuideNav } from '@/components/events/section-guide-nav';
import { VenuePicker } from '@/components/events/venue-picker';
import { VenueSetupForm } from '@/components/events/venue-setup-form';
import { VenueHoldPanel } from '@/components/events/venue-hold-panel';
import { VenuePaymentPanel } from '@/components/events/venue-payment-panel';
import { VenueQuoteCard } from '@/components/events/venue-quote-card';
import { VenueRainChecksCard } from '@/components/events/venue-rain-checks-card';
import { VenueLeagueCard } from '@/components/events/venue-league-card';
import { VenueWaitlistCard } from '@/components/events/venue-waitlist-card';
import { VenueExtensionsCard } from '@/components/events/venue-extensions-card';
import { stripePublishableKey } from '@/lib/server/env';
import { eventHref, sendReadiness } from '@/lib/event-form';
import { business } from '@/lib/server/business';
import { gateAll } from '@/lib/server/can';
import { canvaOutcomeOf } from '@/lib/canva-outcome';
import { canvaStatus } from '@/lib/server/canva';
import { csrfToken } from '@/lib/server/csrf';
import {
  eventCostShare,
  eventFormRules,
  eventParticipants,
  eventSchemes,
  eventView,
  eventVenueSetup,
  eventVenueHold,
  eventVenueWaitlist,
  eventVenueBooking,
  eventVenueExtensions,
  eventVenuePayment,
  eventVenueQuote,
  eventVenueRainChecks,
  eventVenueLeague,
  eventCohosts,
  eventInvitationStyle,
  eventOccasion,
  eventVisibility,
  invitationStyleTemplates,
  inviteeSuggestions,
  rsvpFormRules,
  rsvpSettings,
  themeProducts,
} from '@/lib/server/events';
import { myFlagsOf } from '@/lib/server/flags';
import { cardImages, drawableUnasked, viewerImage } from '@/lib/server/media';
import { phoneCountryOptions, viewerPhoneDefault } from '@/lib/server/phone-countries';
import { hasSessionCookie } from '@/lib/server/session';
import { friends, peopleIn } from '@/lib/server/social';
import { topics, venueTypes } from '@/lib/server/taxonomy';
import { MeetupGuestsPanel } from '@/components/events/meetup-guests-panel';
import { MeetupInvitePanel } from '@/components/events/meetup-invite-panel';
import { meetupGuestList, meetupRsvpSettings } from '@/lib/server/meetup-guests';

/** How many lines each section's guide has (`events.edit.guide.<id>.<n>`). */
const GUIDE_STEPS = {
  plan: 2,
  details: 4,
  venue: 4,
  theme: 3,
  participants: 3,
  'cost-share': 3,
  send: 3,
} as const;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.edit');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

/** TASK-284: `?units=a,b` as uuids only (anything else dropped), at most 50. */
function venueUnitsParamOf(value: string | string[] | undefined): string[] {
  const text = Array.isArray(value) ? value.join(',') : (value ?? '');
  return text
    .split(',')
    .filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id))
    .slice(0, 50);
}

export default async function EditEventPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ eventId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { eventId } = await params;
  // How a Canva connection ended, from the callback's landing (TASK-234).
  const canvaOutcome = canvaOutcomeOf((await searchParams)['canva']);
  // TASK-284: the courts the Game form's calendar picked, to tick on the hold.
  const pickedUnits = venueUnitsParamOf((await searchParams)['units']);
  if (!(await hasSessionCookie())) {
    redirect(`/login?next=${encodeURIComponent(`/events/${eventId}/edit`)}`);
  }

  const view = await eventView(eventId);
  if (view === null || !isOrganizerEvent(view)) notFound();
  const event = view;

  const costShareKind = isCostShareEventType(event.type) ? event.type : null;
  const [
    t,
    locale,
    defaultTimeZone,
    csrf,
    rules,
    participants,
    costShare,
    schemes,
    theme,
    venue,
    topicList,
    friendList,
    gates,
    rsvp,
    formRules,
    flags,
  ] = await Promise.all([
    getTranslations('events'),
    getLocale(),
    getTimeZone(),
    csrfToken(),
    eventFormRules(),
    eventParticipants(event.id),
    costShareKind === null ? null : eventCostShare(event.id),
    costShareKind === null ? [] : eventSchemes(event.id),
    themeProducts(event.themeProductIds),
    event.venueBusinessId === null ? null : business(event.venueBusinessId),
    topics(),
    friends(),
    gateAll([
      'event.online',
      'event.hybrid',
      'event.recurring',
      'event.ai_generate',
      'registration.forms',
      // TASK-177 · `EVT-18`: Design with Canva, behind the flag `canva`.
      'canva.design',
    ]),
    /*
     * `null` where RSVPs have never been opened, which is every new event:
     * `GET …/rsvp-settings` is a 404 until a `PUT` opens them. Whether to draw
     * the section is `eventTypeTakesRsvps` below, not this read.
     */
    eventTypeTakesRsvps(event.type) ? rsvpSettings(event.id) : Promise.resolve(null),
    // P100j: the builder's rules for this organizer; `null` for anybody else.
    eventTypeTakesRsvps(event.type) ? rsvpFormRules(event.id) : Promise.resolve(null),
    // TASK-240: venue types (the search filter and the set-up), behind `venue_types`.
    myFlagsOf([
      'venue_types',
      'venue_instant_book',
      'venue_facility_payment',
      'venue_quotes',
      'venue_rain_checks',
      'venue_external_booking',
      'venue_leagues',
      'venue_waitlist',
      'venue_session_extensions',
    ]),
  ]);
  if (rules === null) notFound();

  const [typeRegistry, venueSetup]: readonly [readonly VenueType[], EventVenueSetup | null] =
    flags.venue_types ? await Promise.all([venueTypes(), eventVenueSetup(event.id)]) : [[], null];
  // TASK-241c: instant booking's hold, for an event at a venue.
  // TASK-243g: or a venue that books on its own site, which the same read answers.
  const venueHold =
    (flags.venue_instant_book || flags.venue_external_booking) && event.venueBusinessId !== null
      ? await eventVenueHold(event.id)
      : null;
  // TASK-243n: the venue's lane waitlist, for an event whose lanes can be held instantly.
  const venueWaitlist =
    flags.venue_waitlist && flags.venue_instant_book && event.venueBusinessId !== null
      ? await eventVenueWaitlist(event.id)
      : null;
  // TASK-243r: the booking's session extensions, and whether it may be extended now.
  const [venueBooking, venueExtensions] =
    flags.venue_session_extensions && event.venueBusinessId !== null
      ? await Promise.all([
          eventVenueBooking(event.id).catch(() => null),
          eventVenueExtensions(event.id),
        ])
      : [null, null];
  const extendable =
    venueBooking !== null &&
    venueBooking.status === 'accepted' &&
    Date.parse(venueBooking.slotEnd) > new Date().getTime();
  // TASK-241d: what the organizer owes the venue for the courts.
  const venuePayment =
    flags.venue_facility_payment && event.venueBusinessId !== null
      ? await eventVenuePayment(event.id)
      : null;
  // TASK-243e: the venue's quote on an outing or party request.
  const venueQuote =
    flags.venue_quotes && event.venueBusinessId !== null ? await eventVenueQuote(event.id) : null;
  // TASK-243f: rain checks the organizer holds at this venue.
  const venueRainChecks =
    flags.venue_rain_checks && event.venueBusinessId !== null
      ? await eventVenueRainChecks(event.id)
      : [];
  // TASK-243m: an occurrence of a repeating series at a venue may be booked as a league.
  const venueLeague =
    flags.venue_leagues && event.venueBusinessId !== null && event.seriesId !== null
      ? await eventVenueLeague(event.id)
      : null;
  // The full entries for the types this event may be set up as (their fields).
  const setupTypes =
    venueSetup === null
      ? []
      : [
          ...typeRegistry.filter((type) => venueSetup.choices.some((c) => c.id === type.id)),
          ...(venueSetup.type !== null &&
          !typeRegistry.some((type) => type.id === venueSetup.type?.id)
            ? [venueSetup.type]
            : []),
        ];
  // Only a type whose fields this page can draw is offered.
  const setupChoices =
    venueSetup === null
      ? []
      : venueSetup.choices.filter((choice) => setupTypes.some((type) => type.id === choice.id));

  const [images, people, cover] = await Promise.all([
    cardImages(theme.map((product) => ({ id: product.id, imageIds: product.images }))),
    friendList.kind === 'ok'
      ? peopleIn(friendList.items.filter((f) => f.state === 'accepted').map((f) => f.userId))
      : Promise.resolve(new Map()),
    // TASK-234: the cover as it is now, so an upload or a Canva import shows
    // here, not only on the event page. Read as the viewer (a draft's cover is
    // its managers' alone) and never drawn unasked when covered (q633).
    event.coverMediaId === null
      ? Promise.resolve(undefined)
      : viewerImage(event.coverMediaId).then(drawableUnasked),
  ]);

  const negotiating = event.state !== 'Draft';
  // TASK-173 · `RSVP-6`, `RSVP-8`: a Meetup's guests, for its hosts.
  const [meetupSettings, meetupGuests] =
    event.type === 'meetup'
      ? await Promise.all([meetupRsvpSettings(event.id), meetupGuestList(event.id)])
      : [null, null];
  // TASK-172 · `EVT-15`: the same — a Meetup with `invitation_style` on.
  const style =
    event.type === 'meetup'
      ? await eventInvitationStyle(event.id)
      : { open: false, custom: false, style: null };
  // TASK-263 · `EVT-24`: a party or a game says so at the top of its own form.
  const occasion = event.type === 'meetup' ? await eventOccasion(event.id) : null;
  const kind = createKindOf(event.type, occasion?.occasion);
  // TASK-258b · `EVT-24`: a Meetup, a party or a game is public, unlisted or private.
  const visibility = event.type === 'meetup' ? await eventVisibility(event.id) : null;
  // TASK-171 · `EVT-14`: closed (and so not drawn) unless a Meetup with co-hosts on.
  const cohosts =
    event.type === 'meetup'
      ? await eventCohosts(event.id)
      : { open: false, manage: false, max: 1, items: [] };
  const editable = event.status === 'draft' || event.status === 'published';
  // TASK-240: a Meetup or Date Event is sent with at least this many Theme products.
  const minThemes = costShareKind === null ? 0 : rules.minThemeProducts;
  const missing = [
    ...sendReadiness(event, participants, costShare, minThemes),
    // The courts are owed and Send refuses until they are paid (prod walk, 2026-11-22).
    ...(venuePayment?.status === 'due' ? (['venuePayment'] as const) : []),
  ];
  const timeZones = Intl.supportedValuesOf('timeZone');

  // TASK-177: the Canva status is asked only where `can()` already allows it.
  const canva =
    editable && event.type === 'meetup' && gates['canva.design'] === 'allow'
      ? await canvaStatus()
      : null;
  const showPlanner = gates['event.ai_generate'] === 'allow' && editable && !negotiating;
  // The names the cost-sharing table already uses, so a suggested split and the
  // table underneath it name the same people. `null` for an event with no cost
  // share, which is the planner's signal that there is no split to draw.
  const partyNames =
    costShare === null
      ? null
      : Object.fromEntries(costShare.rows.map((row) => [row.party, row.name]));

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link
          href={eventHref(event.id)}
          className="inline-flex items-center gap-1.5 self-start text-sm underline underline-offset-4"
        >
          <Icon name="arrow-left" />
          {t('edit.backToEvent')}
        </Link>
        <h1 className="type-h1">{event.title ?? t('edit.heading')}</h1>
        <div className="flex flex-wrap items-center gap-2">
          {kind === null ? (
            <Badge size="sm">{t(`new.type.${event.type}`)}</Badge>
          ) : (
            <EventKindBadge kind={kind} label={t(`kind.${kind}`)} />
          )}
          <Badge size="sm">{t(`page.status.${event.status}`)}</Badge>
          {costShareKind === null ? null : (
            <Badge state={event.state} data-testid="event-state">
              {EVENT_STATE_LABELS[event.state]}
            </Badge>
          )}
        </div>
        {negotiating ? (
          <output className="block text-sm text-foreground-muted">{t('edit.negotiating')}</output>
        ) : null}
      </div>

      {occasion === null ? null : (
        <OccasionSummary
          occasion={occasion}
          currency={event.currency}
          locale={locale}
          editHref={editable ? `/events/${encodeURIComponent(event.id)}/occasion` : null}
        />
      )}

      {visibility === null || !editable ? null : (
        <Section id="visibility" title={t('visibility.heading')}>
          <VisibilityForm csrf={csrf} eventId={event.id} visibility={visibility} />
        </Section>
      )}

      {/* Each chip rolls down how to fill its section in (owner, 2026-11-21). */}
      <SectionGuideNav
        label={t('edit.sectionsLabel')}
        hint={t('edit.guideHint')}
        sections={(
          [
            ...(showPlanner ? (['plan'] as const) : []),
            'details',
            'venue',
            'theme',
            'participants',
            ...(costShareKind === null ? [] : (['cost-share', 'send'] as const)),
          ] as const
        ).map((id) => ({
          id,
          label: t(`edit.sections.${id}`),
          steps: Array.from({ length: GUIDE_STEPS[id] }, (_, index) =>
            t(`edit.guide.${id}.${String(index + 1)}`, {
              max: rules.maxThemeProducts,
            }),
          ),
        }))}
      />

      {/*
        §33's planner (P84a's route, P84e's surface). First, because it is the
        thing somebody does *before* filling the sections in — and only while
        those sections can still be changed: a plan the organizer cannot apply
        is a suggestion with nowhere to go. `event.ai_generate` is the same
        quota key the description button asks for, and it ships behind a flag
        seeded off, so a fresh deployment shows neither.
      */}
      {showPlanner ? (
        <Section
          id="plan"
          title={t('plan.sectionTitle')}
          description={t('plan.sectionDescription')}
        >
          <AiPlanner csrf={csrf} eventId={event.id} partyNames={partyNames} />
        </Section>
      ) : null}

      <Section id="details" title={t('edit.sections.details')}>
        {editable ? (
          <DetailsForm
            csrf={csrf}
            event={event}
            rules={rules}
            topics={topicList.map((topic) => ({ id: topic.id, name: topic.name }))}
            people={[...people.values()].map((person) => ({
              userId: person.userId,
              name: person.displayName ?? t('edit.unnamed'),
            }))}
            timeZones={timeZones}
            defaultTimeZone={defaultTimeZone}
            allowOnline={gates['event.online'] === 'allow'}
            allowHybrid={gates['event.hybrid'] === 'allow'}
            allowRecurring={gates['event.recurring'] === 'allow' && costShareKind === null}
            allowAi={gates['event.ai_generate'] === 'allow'}
            canva={canva}
            cover={
              cover === undefined
                ? null
                : {
                    url: cover.url,
                    srcSet: cover.srcSet,
                    width: cover.width,
                    height: cover.height,
                  }
            }
            canvaOutcome={canvaOutcome}
          />
        ) : (
          <p className="text-sm text-foreground-muted">{t('edit.notEditable')}</p>
        )}
      </Section>

      <Section id="venue" title={t('edit.sections.venue')} description={t('venue.description')}>
        <VenuePicker
          csrf={csrf}
          eventId={event.id}
          current={
            venue === null
              ? null
              : { id: venue.id, name: venue.name, slug: venue.slug, coordinates: venue.coordinates }
          }
          startsAt={event.startsAt}
          durationMin={event.durationMin}
          partySize={participants.length + 1}
          locked={negotiating || !editable}
          venueTypes={
            flags.venue_types
              ? typeRegistry.map((type) => ({ id: type.id, name: type.name, kind: type.kind }))
              : null
          }
        />
        {venueSetup === null || setupChoices.length === 0 ? null : (
          <VenueSetupForm
            csrf={csrf}
            eventId={event.id}
            choices={setupChoices.map((choice) => ({
              id: choice.id,
              name: choice.name,
              kind: choice.kind,
            }))}
            types={setupTypes}
            saved={{ venueTypeId: venueSetup.venueTypeId, details: venueSetup.details }}
            game={occasion?.occasion === 'game' ? occasion.details : undefined}
            locked={negotiating || !editable}
          />
        )}
        {venueHold === null ? null : (
          <VenueHoldPanel
            csrf={csrf}
            eventId={event.id}
            venueBusinessId={event.venueBusinessId ?? undefined}
            options={venueHold}
            timezone={event.timezone ?? defaultTimeZone}
            now={new Date().toISOString()}
            locked={negotiating || !editable}
            picked={pickedUnits}
          />
        )}
        {venueWaitlist === null ? null : (
          <VenueWaitlistCard
            csrf={csrf}
            eventId={event.id}
            view={venueWaitlist}
            timezone={event.timezone ?? defaultTimeZone}
            locked={negotiating || !editable}
          />
        )}
        {venueExtensions === null ? null : (
          <VenueExtensionsCard
            csrf={csrf}
            eventId={event.id}
            extensions={venueExtensions}
            open={extendable}
            timezone={event.timezone ?? defaultTimeZone}
          />
        )}
        {venueQuote === null ? null : (
          <VenueQuoteCard
            csrf={csrf}
            eventId={event.id}
            quote={venueQuote}
            timezone={event.timezone ?? defaultTimeZone}
            startsAt={event.startsAt}
            locked={negotiating || !editable}
          />
        )}
        {venueRainChecks.length === 0 ? null : (
          <VenueRainChecksCard
            eventId={event.id}
            checks={venueRainChecks}
            timezone={event.timezone ?? defaultTimeZone}
          />
        )}
        {venueLeague === null ? null : (
          <VenueLeagueCard
            csrf={csrf}
            eventId={event.id}
            view={venueLeague}
            timezone={event.timezone ?? defaultTimeZone}
            locked={!editable}
          />
        )}
        {venuePayment === null ? null : (
          <VenuePaymentPanel
            csrf={csrf}
            eventId={event.id}
            payment={venuePayment}
            locale={await getLocale()}
            publishableKey={stripePublishableKey()}
          />
        )}
      </Section>

      <Section
        id="theme"
        title={t('edit.sections.theme')}
        description={
          minThemes > 0
            ? `${t('theme.description', { max: rules.maxThemeProducts })} ${t('theme.minimum', { min: minThemes })}`
            : t('theme.description', { max: rules.maxThemeProducts })
        }
      >
        <ThemePicker
          csrf={csrf}
          eventId={event.id}
          theme={theme.map((product) => ({
            id: product.id,
            name: product.name,
            priceMinor: product.priceMinor,
            currency: product.currency,
            imageUrl: images.get(product.id)?.url,
          }))}
          max={rules.maxThemeProducts}
          locale={locale}
          locked={negotiating || !editable}
          quantities={
            costShare === null
              ? undefined
              : Object.fromEntries(themeQuantitiesOf(costShare.estimate.lines))
          }
        />
      </Section>

      {/*
       * `RSVP-1`, `RSVP-2` (P86c). Drawn for the kinds that take RSVPs at all
       * — a cost share already asks "are you in", so an RSVP beside it would
       * be a second answer it never sees — and while the event can still be
       * changed. The form both opens RSVPs and edits them, because the read
       * that would tell them apart is a 404 either way.
       */}
      {eventTypeTakesRsvps(event.type) && editable ? (
        <Section
          id="rsvps"
          title={t('edit.sections.rsvps')}
          description={t('rsvpSettings.description')}
        >
          <RsvpSettingsForm csrf={csrf} eventId={event.id} settings={rsvp} />
        </Section>
      ) : null}

      {/*
       * `NET-1`, `RSVP-1` (P100j): the registration form. Its own section and
       * its own save, because the questions are a repeating sub-form the limits
       * form only carries through untouched. A form is added to RSVPs that are
       * open — the limits form above is what opens them.
       */}
      {eventTypeTakesRsvps(event.type) && editable && formRules !== null ? (
        <Section
          id="registration-form"
          title={t('edit.sections.registration-form')}
          description={t('registrationBuilder.description')}
        >
          {rsvp === null ? (
            <p className="text-sm text-foreground-muted" data-testid="builder-not-open">
              {t('registrationBuilder.notOpen')}
            </p>
          ) : (
            <RegistrationFormBuilder
              csrf={csrf}
              eventId={event.id}
              rules={formRules}
              saved={rsvp.questions}
              forms={gates['registration.forms'] ?? 'hide'}
              answersHref={
                formRules.answersExport && rsvp.questions.length > 0
                  ? eventAnswersExportHref(event.id)
                  : null
              }
            />
          )}
        </Section>
      ) : null}

      <Section id="participants" title={t('edit.sections.participants')}>
        <ParticipantsForm
          csrf={csrf}
          eventId={event.id}
          participants={participants}
          cap={participantCapFor(event.type, rules.maxParticipants)}
          isDate={event.type === 'date'}
          locked={negotiating || !editable}
          draft={!negotiating}
          phoneCountries={phoneCountryOptions(locale)}
          phoneDefault={await viewerPhoneDefault()}
          invitees={
            negotiating || !editable
              ? { open: false, items: [] }
              : await inviteeSuggestions(event.id)
          }
        />
      </Section>

      {style.open && editable ? (
        <Section id="style" title={t('edit.sections.style')} description={t('style.sectionHint')}>
          <InvitationStyleForm
            csrf={csrf}
            eventId={event.id}
            title={event.title ?? t('page.untitled')}
            current={style}
            templates={(await invitationStyleTemplates()).items}
          />
        </Section>
      ) : null}

      {meetupSettings?.open === true && meetupGuests !== null ? (
        <Section
          id="guests"
          title={t('edit.sections.guests')}
          description={t('meetupGuests.sectionHint')}
        >
          {/* TASK-174 · `NOT-3`: invite by email, when the API says hosts may. */}
          {meetupSettings.invitationsOpen ? (
            <MeetupInvitePanel
              csrf={csrf}
              eventId={event.id}
              published={event.status === 'published'}
            />
          ) : null}
          <MeetupGuestsPanel
            csrf={csrf}
            eventId={event.id}
            timezone={event.timezone ?? defaultTimeZone}
            settings={meetupSettings}
            guests={meetupGuests}
            exportHref={eventAnswersExportHref(event.id)}
          />
        </Section>
      ) : null}

      {cohosts.open ? (
        <Section
          id="cohosts"
          title={t('edit.sections.cohosts')}
          description={t('cohosts.hint', { max: cohosts.max })}
        >
          <CohostsForm
            csrf={csrf}
            eventId={event.id}
            cohosts={cohosts}
            invitees={cohosts.manage && editable ? (await inviteeSuggestions(event.id)).items : []}
            handOverOpen={!negotiating && editable}
          />
        </Section>
      ) : null}

      {costShareKind === null || costShare === null ? null : (
        <>
          <Section
            id="cost-share"
            title={t('edit.sections.cost-share')}
            description={t(`costShare.description.${costShareKind}`)}
          >
            {/* Keyed on who is on the event, not on the scheme: a saved scheme
                re-renders into the same form, which keeps its "saved" answer, while a
                participant added or removed is a different table. */}
            <CostShareForm
              key={costShare.rows.map((row) => row.party).join(',')}
              csrf={csrf}
              eventId={event.id}
              eventType={costShareKind}
              view={costShare}
              schemes={schemes}
              locale={locale}
              locked={negotiating}
              draft={!negotiating}
            />
          </Section>

          {negotiating ? null : (
            <Section id="send" title={t('edit.sections.send')}>
              <SendPanel
                csrf={csrf}
                eventId={event.id}
                eventType={costShareKind}
                missing={missing}
                idempotencyKey={`event-send:${event.id}:${crypto.randomUUID()}`}
              />
            </Section>
          )}
        </>
      )}

      <OrganizerActions csrf={csrf} eventId={event.id} type={event.type} status={event.status} />
    </div>
  );
}
