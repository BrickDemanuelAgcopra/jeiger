/**
 * `/events/:eventId` — the event page (P52 · `EVT-3`..`EVT-9`, `CS-3`, `CS-7`;
 * feature map §11 "Event photos, reviews, comments, chat", "Save event,
 * personal calendar, .ics, Google Calendar"; §12 "View status").
 *
 * ## Public, and still per viewer
 *
 * `GET /events/:id` is `@Public()`: a visitor sees what a stranger may, an
 * attendee sees the online link once `EventOnlineAccess` admits them, and an
 * editor gets the organizer view with PDD §8.1's `state`. A Date Event or a
 * private group's event is a 404 to anybody else, which is `notFound()` here —
 * the page never says that an event it cannot show exists.
 *
 * ## The state badge
 *
 * `state` travels on the organizer view and on the cost-share table, which the
 * API reads to the organizer and to everybody on the event. So an organizer
 * and an invitee both see *Sent*, *Partially accepted*, *Confirmed*; a
 * stranger to the negotiation sees the publication status only, because the
 * negotiation is not theirs to follow.
 *
 * ## Sections a viewer cannot use are left out, not disabled
 *
 * RSVP only where the event has opened RSVPs (a cost-share kind is answered
 * through its invitation instead — P53's `/events/:id/invitation`, linked for
 * everybody on the negotiation, and the organizer's `/events/:id/responses`
 * once sent); the review composer only where
 * `reviewComposer.shown` (P50's `event_reviews` flag and attendance rules),
 * with the reason otherwise; photo upload only where `album.canContribute`.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Button, CostShareTable, formatMoney, Icon } from '@jeiger/ui';
import {
  EVENT_STATE_LABELS,
  GUEST_INVITES_DEFAULT,
  createKindOf,
  eventMoneyPagePath,
  isCostShareEventType,
  isOfficialEventType,
  isOrganizerEvent,
  schemeHidesCostInputs,
  venueDetailLabel,
  withTrafficSource,
  type EventState,
} from '@jeiger/contracts';

import {
  ChatButton,
  CommentForm,
  PhotoUpload,
  RsvpPanel,
  SaveButton,
} from '@/components/events/event-page-actions';
import {
  RegistrationAnswersProvider,
  RegistrationQuestions,
} from '@/components/events/registration-questions';
import { AdSlot } from '@/components/ads/ad-slot';
import { EventShareQr } from '@/components/events/event-share-qr';
import { FundraisingSection } from '@/components/events/fundraising-section';
import { OrganizerActions } from '@/components/events/organizer-actions';
import { glassPanel, panelTile } from '@/components/events/panels';
import { ShareDatePanel } from '@/components/events/share-date-panel';
import { RpsPaymentDialog } from '@/components/play/rps-payment-dialog';
import { WaitlistPanel } from '@/components/events/waitlist-panel';
import { PhotoGallery } from '@/components/business/photo-gallery';
import { RichText } from '@/components/rich-text';
import { ReviewComposer } from '@/components/reviews/review-composer';
import { ReviewList } from '@/components/reviews/review-list';
import { eventDoorHref, eventWaitlistHref, myTicketHref } from '@/lib/attendance-view';
import { eventEditHref, formatEventWhen, googleCalendarUrl } from '@/lib/event-form';
import { OccasionSummary } from '@/components/events/occasion-summary';
import { EventKindBadge } from '@/components/events/event-kind-badge';
import { GameResultsPanel } from '@/components/events/game-results-panel';
import { DatePollPanel } from '@/components/events/date-poll-panel';
import { GuestInviteFriend } from '@/components/events/guest-invite-friend';
import { eventPreviewMetadata } from '@/lib/event-preview';
import { myInvitationHref, responsesHref } from '@/lib/invitation-form';
import { business, gallery } from '@/lib/server/business';
import { myReview, reportReasons, reviewSummary, reviews } from '@/lib/server/content';
import { cachedPublicFlags } from '@/lib/server/cached';
import { eventShareQr } from '@/lib/server/event-share-qr';
import { CohostInvitationPrompt } from '@/components/events/cohost-invitation-prompt';
import { InvitationStyleFrame } from '@/components/events/style/invitation-style-frame';
import { csrfToken } from '@/lib/server/csrf';
import { dateShare, isRefused } from '@/lib/server/dating';
import {
  commentReplies,
  eventComments,
  eventCostShare,
  eventParticipants,
  eventRpsPayment,
  eventVenueBooking,
  eventVenueSetup,
  eventOccasion,
  gameResults,
  datePoll,
  eventInvitationStyle,
  eventView,
  myCohostInvitations,
  myRsvp,
  myWaitlistEntry,
  publicEventView,
  rsvpSettings,
  themeProducts,
} from '@/lib/server/events';
import {
  cachedImage,
  cachedImages,
  cardImages,
  drawableUnasked,
  toResolvedImage,
  viewerImage,
} from '@/lib/server/media';
import {
  fundraisingDonors,
  fundraisingView,
  isRefused as givingRefused,
} from '@/lib/server/giving';
import { photoSafetyByKey } from '@/lib/server/photo-safety';
import { myProfile } from '@/lib/server/profile';
import { isRefused as ticketsRefused, ticketTiers } from '@/lib/server/tickets';
import { hasSessionCookie } from '@/lib/server/session';
import { absoluteUrl } from '@/lib/server/site';
import { topics } from '@/lib/server/taxonomy';
import { boostHref } from '@/lib/boost-view';
import { eventBroadcastsHref } from '@/lib/broadcast-view';
import { buyTicketsHref, manageTicketsHref } from '@/lib/ticket-view';
import { MeetupRsvpCard } from '@/components/events/meetup-rsvp-card';
import { guestPassFor, meetupPublicGuests, myMeetupGuest } from '@/lib/server/meetup-guests';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ eventId: string }>;
}): Promise<Metadata> {
  const { eventId } = await params;
  const [event, t] = await Promise.all([eventView(eventId), getTranslations('events.page')]);
  if (event === null) return { title: t('notFound'), robots: { index: false, follow: false } };
  // A Date Event is two people; nothing about it belongs in a search engine.
  const indexable = event.type !== 'date' && event.status === 'published';
  return {
    title: event.title ?? t('untitled'),
    robots: indexable ? undefined : { index: false, follow: false },
    ...(await previewOf(eventId, t('untitled'))),
  };
}

/**
 * TASK-170 · `EVT-13` (PRD §12 q1267): the link preview, from what a
 * signed-out visitor may see — never from the viewer's own organizer view —
 * and only while `event_link_previews` is on. A Date Event never unfurls.
 */
async function previewOf(
  eventId: string,
  untitled: string,
): Promise<ReturnType<typeof eventPreviewMetadata> | Record<string, never>> {
  const flags = await cachedPublicFlags();
  if (flags['event_link_previews'] !== true) return {};
  const visible = await publicEventView(eventId);
  if (visible === null || visible.type === 'date' || visible.status !== 'published') return {};
  return eventPreviewMetadata(visible, untitled, absoluteUrl);
}

const REVIEW_PAGE_SIZE = 10;

export default async function EventPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ eventId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ eventId }, query] = await Promise.all([params, searchParams]);
  const event = await eventView(eventId);
  if (event === null) notFound();

  const organizer = isOrganizerEvent(event);
  const costShareKind = isCostShareEventType(event.type);

  const [t, locale, signedIn, csrf, costShare, theme, venue, topicList] = await Promise.all([
    getTranslations('events'),
    getLocale(),
    hasSessionCookie(),
    csrfToken(),
    costShareKind ? eventCostShare(event.id) : Promise.resolve(null),
    themeProducts(event.themeProductIds),
    event.venueBusinessId === null ? Promise.resolve(null) : business(event.venueBusinessId),
    topics(),
  ]);

  const published = event.status === 'published';
  const fundraisingKind = event.type === 'fundraising';
  const [
    cover,
    themeImages,
    participants,
    booking,
    settings,
    rsvp,
    comments,
    photos,
    reviewPage,
    summary,
    mine,
    reasons,
    queueEntry,
    tiers,
    viewer,
    fundraising,
    donors,
    venueSetup,
    occasion,
  ] = await Promise.all([
    // The cover, unless it is covered — an event page's banner has nowhere to
    // put the controls a cover needs (q633). The album below draws its own.
    event.coverMediaId === null
      ? Promise.resolve(undefined)
      : // A draft's cover is visible to its managers only, so it is read as the viewer.
        (published ? cachedImage(event.coverMediaId) : viewerImage(event.coverMediaId)).then(
          drawableUnasked,
        ),
    cardImages(theme.map((product) => ({ id: product.id, imageIds: product.images }))),
    organizer ? eventParticipants(event.id) : Promise.resolve([]),
    organizer && event.venueBusinessId !== null
      ? eventVenueBooking(event.id)
      : Promise.resolve(null),
    !costShareKind && published ? rsvpSettings(event.id) : Promise.resolve(null),
    !costShareKind && published && signedIn ? myRsvp(event.id) : Promise.resolve(null),
    published ? eventComments(event.id) : Promise.resolve({ items: [], total: 0 }),
    published ? gallery('event', event.id, { order: 'recent', limit: 12 }) : Promise.resolve([]),
    published
      ? reviews({
          entityType: 'event',
          entityId: event.id,
          sort: 'default',
          limit: REVIEW_PAGE_SIZE,
        })
      : Promise.resolve({ items: [], total: 0 }),
    reviewSummary('event', event.id),
    signedIn && event.reviewComposer?.shown === true
      ? myReview('event', event.id)
      : Promise.resolve(null),
    signedIn && published ? reportReasons('review') : Promise.resolve([]),
    // The queue and the price list, each read only where it can mean anything:
    // a cost-share kind has no RSVP and therefore no queue, and an event that
    // says it is not paid has nothing on sale (`EventRsvpFacts.isPaid` is the
    // organizer's own answer, never inferred from whether a tier exists).
    !costShareKind && published && signedIn ? myWaitlistEntry(event.id) : Promise.resolve(null),
    published && event.isPaid ? ticketTiers(event.id) : Promise.resolve(null),
    /*
     * P87e · `EVT-10` — who is reading, but only where it decides something.
     * The Boost is the **organizer's alone** (`assertOrganizerOwned`, PRD §12
     * q660), and `organizer` above is the wider "may edit" — the organizer
     * *or* `permission.event.edit` at the group. So the button needs an
     * identity, and asking for one on every view of a public event page would
     * be a request per reader for a control almost nobody is drawn.
     */
    organizer && published ? myProfile() : Promise.resolve(null),
    /*
     * TASK-103c · `RSVP-5` — a fundraising event's campaign and its donor
     * list. Both are public reads (the totals bar is why somebody followed the
     * link); the campaign read also settles the donor's own open payments, so
     * a donor back from the card step sees their gift counted.
     */
    fundraisingKind ? fundraisingView(event.id) : Promise.resolve(null),
    fundraisingKind ? fundraisingDonors(event.id) : Promise.resolve(null),
    // TASK-240: the venue type and its details; signed in only, and never fatal.
    signedIn ? eventVenueSetup(event.id) : Promise.resolve(null),
    // TASK-251: a party's or a game's details; signed in only, and never fatal.
    signedIn && event.type === 'meetup' ? eventOccasion(event.id) : Promise.resolve(null),
  ]);
  // TASK-263 · `EVT-24`: Meetup, Date, Party or Friendly game. The occasion is a
  // signed-in read, so a signed-out reader of a Meetup keeps the kind's own label
  // rather than being told a party is a plain Meetup.
  const kind =
    event.type === 'meetup' && !signedIn ? null : createKindOf(event.type, occasion?.occasion);
  // TASK-262 · `EVT-24`: a game's scores, for the people who can read them.
  const results = kind === 'game' ? await gameResults(event.id) : null;
  // TASK-260: a party's date poll, for the people it asks.
  const poll = kind === 'party' ? await datePoll(event.id) : null;
  const competitive = occasion?.occasion === 'game' && occasion.details.competitive === true;
  const setupType = venueSetup?.venueTypeId === null ? null : (venueSetup?.type ?? null);
  const setupLines =
    setupType === null || venueSetup === null
      ? []
      : setupType.eventFields.flatMap((field) => {
          const value = venueSetup.details[field.key];
          if (value === undefined) return [];
          // Yes and No in the reader's language; the rest is the registry's own words.
          const text =
            typeof value === 'boolean'
              ? t(value ? 'venueSetup.yes' : 'venueSetup.no')
              : venueDetailLabel(field, value);
          return [{ key: field.key, label: field.label, value: text }];
        });

  const replies = new Map(
    await Promise.all(
      comments.items
        .filter((comment) => comment.replyCount > 0)
        .map(async (comment) => [comment.id, await commentReplies(comment.id)] as const),
    ),
  );
  const reviewImages = await cachedImages(reviewPage.items.flatMap((review) => review.mediaIds));

  /**
   * The Boost is the organizer's own purchase, not an editor's (PRD §12 q660) —
   * and never on an official event, whose `organizerUserId` is a staff member
   * the API refuses to let pay for the platform's event (P88f, q701).
   */
  const isTheOrganizer =
    viewer !== null && event.organizerUserId === viewer.userId && !isOfficialEventType(event.type);
  const state: EventState | null = organizer ? event.state : (costShare?.state ?? null);
  /*
   * P72 · `DATE-6` Share Date: offered to the two daters of a confirmed Date
   * Event (the organizer, or an invitee with a cost-share view). The API
   * re-checks `shareDateEligibility` and the `share_date` flag on the write.
   */
  const shareable =
    signedIn &&
    event.type === 'date' &&
    state === 'Confirmed' &&
    event.startsAt !== null &&
    (organizer || costShare !== null);
  const share = shareable ? await dateShare(event.id) : null;
  /*
   * TASK-211 · `RPS-5` (PRD §12 q1338): after the match, who pays is a
   * question the loser answers — asked here until it is answered, so the
   * pop-up follows the loser off the play page. The API says whether this
   * viewer is asked, choosing or waiting; `null` for anybody else.
   */
  const rpsPayment =
    signedIn &&
    event.type === 'date' &&
    state === 'PartiallyAccepted' &&
    (organizer || costShare !== null)
      ? await eventRpsPayment(event.id)
      : null;
  const when = formatEventWhen(event, locale);
  const topicNames = topicList.filter((topic) => event.topicIds.includes(topic.id));
  const pagePath = `/events/${event.id}`;
  const google = googleCalendarUrl(event, absoluteUrl(pagePath));
  const photoList = photos
    .map((item) => {
      const image = toResolvedImage(item);
      return image === undefined
        ? undefined
        : {
            id: item.id,
            url: image.url,
            srcSet: image.srcSet,
            width: image.width,
            height: image.height,
            caption: item.caption,
            sensitive: image.sensitive,
            previewUrl: image.previewUrl,
          };
    })
    .filter((photo): photo is NonNullable<typeof photo> => photo !== undefined);
  /*
   * The cover's controls on an event album (`MED-1`, P85a). Report only: an
   * album's items hang off the **event**, so there is no account to block, and
   * whether this viewer may delete one is a question the wire does not answer.
   */
  const photoSafety = await photoSafetyByKey(
    photoList.map((photo) => ({ key: photo.id, mediaId: photo.id, sensitive: photo.sensitive })),
  );

  // TASK-172 · `EVT-15`: a Meetup's Invitation Style, when it has one.
  const look = event.type === 'meetup' ? (await eventInvitationStyle(event.id)).style : null;

  // TASK-173 · `RSVP-6`, `RSVP-7`: a published Meetup's RSVP, when it is open.
  const meetupRsvp = event.type === 'meetup' ? await meetupPublicGuests(event.id) : null;
  // TASK-174 · `EVT-13`: the share QR, when the API draws one for this viewer.
  const shareQr = published && (await eventShareQr(event.id, 'svg')) !== null;
  const meetupMine = meetupRsvp?.open === true ? await myMeetupGuest(event.id) : null;
  // TASK-260: a going guest may invite friends when the party allows it.
  const guestInviteCap =
    occasion?.occasion === 'party' &&
    occasion.details.guestsCanInvite === true &&
    (meetupMine?.status === 'going' || meetupMine?.status === 'approved')
      ? (occasion.details.guestInviteMax ?? GUEST_INVITES_DEFAULT)
      : null;
  const meetupMode = signedIn
    ? ('signed_in' as const)
    : meetupMine !== null && (await guestPassFor()) !== undefined
      ? ('pass' as const)
      : ('visitor' as const);

  // TASK-171 · `EVT-14`: somebody asked to co-host answers here.
  const cohostInvitation =
    signedIn && event.type === 'meetup'
      ? (await myCohostInvitations()).items.find((item) => item.eventId === event.id)
      : undefined;

  return (
    // TASK-117s PR-2: the kit's surfaces. The header is the page's one hero
    // panel (`shadow-float`); every section below it is a floating glass panel.
    <article className="mx-auto flex w-full max-w-3xl flex-col gap-6" aria-labelledby="event-title">
      <header className={glassPanel({ hero: true })}>
        {look !== null || cover === undefined ? null : (
          <img
            src={cover.url}
            srcSet={cover.srcSet}
            alt=""
            width={cover.width}
            height={cover.height}
            className="max-h-80 w-full rounded-md object-cover"
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          {kind === null ? (
            <Badge size="sm">{t(`new.type.${event.type}`)}</Badge>
          ) : (
            <EventKindBadge kind={kind} label={t(`kind.${kind}`)} />
          )}
          {state === null ? (
            <Badge size="sm" data-testid="event-status">
              {t(`page.status.${event.status}`)}
            </Badge>
          ) : (
            <Badge state={state} data-testid="event-state">
              {EVENT_STATE_LABELS[state]}
            </Badge>
          )}
          {event.format === 'in_person' ? null : (
            <Badge size="sm" tone="uv">
              {t(`details.format.${event.format}`)}
            </Badge>
          )}
        </div>
        {look === null ? (
          <h1 id="event-title" className="type-h1">
            {event.title ?? t('page.untitled')}
          </h1>
        ) : (
          <InvitationStyleFrame
            look={look}
            posterLabel={t('style.posterAlt', { title: event.title ?? t('page.untitled') })}
          >
            <h1 id="event-title" className="type-h1">
              {event.title ?? t('page.untitled')}
            </h1>
          </InvitationStyleFrame>
        )}
        {/*
          P88f · PRD §12 q703: an official event is the platform's, so it is
          presented as run by JEIGER Community. `organizerUserId` names
          whichever staff member created it and is never presented as its host;
          hosts and speakers the team added are listed below as for any event.
        */}
        {isOfficialEventType(event.type) ? (
          <p className="text-sm font-semibold" data-testid="event-official-host">
            {t('page.officialHost')}
          </p>
        ) : null}
        <p
          className="flex items-center gap-2 text-sm text-foreground-muted"
          data-testid="event-when"
        >
          <Icon name="calendar" className="size-4" />
          {when ?? t('page.noDate')}
        </p>
        {event.status === 'cancelled' ? (
          <output className="block rounded-md border border-danger bg-danger-soft p-3 text-sm">
            {t('page.cancelled', { reason: event.cancelReason ?? '' })}
          </output>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {organizer ? (
            <Button asChild size="sm">
              <Link href={eventEditHref(event.id)}>
                <Icon name="pencil" />
                {t('page.edit')}
              </Link>
            </Button>
          ) : null}
          {organizer && costShareKind && event.state !== 'Draft' ? (
            <Button asChild size="sm" variant="secondary">
              <Link href={responsesHref(event.id)}>
                <Icon name="list" />
                {t('page.responses')}
              </Link>
            </Button>
          ) : null}
          {!organizer && costShare !== null ? (
            <Button asChild size="sm">
              <Link href={myInvitationHref(event.id)}>
                <Icon name="send" />
                {t('page.myInvitation')}
              </Link>
            </Button>
          ) : null}
          {/*
           * P86c · `RSVP-2`, `RSVP-3`, `RSVP-4` — the three organizer consoles
           * for an event that takes RSVPs. They are drawn where the *page*
           * knows the viewer may edit, and each one's API read is a 404 for
           * anybody else, so a stale link costs a `notFound()` and never a
           * half-rendered console. The door is left out here because a host
           * who is not an editor reaches it from their own list, and this
           * block only knows about editors.
           */}
          {organizer && !costShareKind && published ? (
            <>
              <Button asChild size="sm" variant="secondary">
                <Link href={eventWaitlistHref(event.id)}>{t('page.queue')}</Link>
              </Button>
              <Button asChild size="sm" variant="secondary">
                <Link href={eventDoorHref(event.id)}>{t('page.door')}</Link>
              </Button>
              {/*
                P88d · `NOT-1` — broadcasts. Only a kind that takes RSVPs has
                the audiences a broadcast names (attendees, Going, Maybe, the
                queue); a cost-share kind's people answer an invitation instead.
              */}
              <Button asChild size="sm" variant="secondary">
                <Link href={eventBroadcastsHref(event.id) as Route}>{t('page.broadcasts')}</Link>
              </Button>
              {event.isPaid ? (
                <Button asChild size="sm" variant="secondary">
                  <Link href={manageTicketsHref(event.id)}>{t('page.manageTickets')}</Link>
                </Button>
              ) : null}
            </>
          ) : null}
          {/* TASK-258c (q1486): a paid Meetup sells tickets too. */}
          {organizer && event.type === 'meetup' && event.isPaid && published ? (
            <Button asChild size="sm" variant="secondary">
              <Link href={manageTicketsHref(event.id)}>{t('page.manageTickets')}</Link>
            </Button>
          ) : null}
          {/*
            P87e · `EVT-10` — the organizer's Event Boost. Drawn for the
            organizer alone, because that is who `PromotionService` admits;
            an editor who follows a stale link is told so on the screen.
          */}
          {isTheOrganizer && published ? (
            <Button asChild size="sm" variant="secondary">
              <Link href={boostHref(event.id) as Route}>
                <Icon name="sparkles" />
                {t('page.boost')}
              </Link>
            </Button>
          ) : null}
          {/* P77 · CS-8: once confirmed, the event's money — every line for the organizer, your own otherwise. */}
          {((organizer || costShare !== null) &&
            costShareKind &&
            (state === 'Confirmed' || state === 'Cancelled')) ||
          (organizer && (event.isPaid || fundraisingKind)) ? (
            <Button asChild size="sm" variant="secondary">
              <Link href={eventMoneyPagePath(event.id) as Route}>
                <Icon name="hand-coins" />
                {t('page.money')}
              </Link>
            </Button>
          ) : null}
          {signedIn && published ? (
            <SaveButton csrf={csrf} eventId={event.id} saved={event.saved === true} />
          ) : null}
          {signedIn && published ? <ChatButton csrf={csrf} eventId={event.id} /> : null}
          {event.startsAt === null ? null : (
            <>
              <Button asChild variant="secondary" size="sm">
                <a href={`/api/events/${event.id}/calendar.ics`} download>
                  <Icon name="calendar-plus" />
                  {t('page.calendar.ics')}
                </a>
              </Button>
              {google === undefined ? null : (
                <Button asChild variant="secondary" size="sm">
                  <a href={google} target="_blank" rel="noopener noreferrer">
                    <Icon name="external-link" />
                    {t('page.calendar.google')}
                  </a>
                </Button>
              )}
            </>
          )}
        </div>
        {shareQr ? <EventShareQr eventId={event.id} /> : null}
        {!signedIn ? (
          <p className="text-sm">
            <Link
              href={`/login?next=${encodeURIComponent(pagePath)}`}
              className="underline underline-offset-4"
            >
              {t('page.signIn')}
            </Link>
          </p>
        ) : null}
      </header>
      {rpsPayment === null ? null : (
        <RpsPaymentDialog
          view={rpsPayment}
          csrf={csrf}
          idempotencyKey={`rps-payment:${event.id}:${crypto.randomUUID()}`}
          returnTo={pagePath}
        />
      )}

      {meetupRsvp === null || !meetupRsvp.open || !published ? null : (
        <MeetupRsvpCard
          csrf={csrf}
          eventId={event.id}
          view={meetupRsvp}
          mine={meetupMine}
          mode={meetupMode}
        />
      )}

      {cohostInvitation === undefined ? null : (
        <CohostInvitationPrompt csrf={csrf} invitation={cohostInvitation} />
      )}

      {organizer ? (
        <section aria-labelledby="organizer-heading" className={glassPanel()}>
          <h2 id="organizer-heading" className="type-h3">
            {t('page.organizerTools')}
          </h2>
          <OrganizerActions
            csrf={csrf}
            eventId={event.id}
            type={event.type}
            status={event.status}
            publishDirectly={meetupRsvp?.open === true}
          />
        </section>
      ) : null}

      {shareable ? (
        <ShareDatePanel
          eventId={event.id}
          share={share === null || isRefused(share) ? null : share}
          csrf={csrf}
        />
      ) : null}

      {event.description === null || event.description.trim().length === 0 ? null : (
        <section aria-labelledby="about-heading" className={glassPanel()}>
          <h2 id="about-heading" className="type-h3">
            {t('page.about')}
          </h2>
          <RichText html={event.description} className="prose text-sm" />
        </section>
      )}

      {event.online === null ? null : (
        <section aria-labelledby="online-heading" className={glassPanel({ className: 'text-sm' })}>
          <h2 id="online-heading" className="type-h3">
            {t('page.online.heading')}
          </h2>
          {event.online.url === null ? (
            <p>{t('page.online.hidden')}</p>
          ) : (
            <>
              <a
                href={event.online.url}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                {t('page.online.join')}
              </a>
              {event.online.password === null ? null : (
                <p>{t('page.online.password', { password: event.online.password })}</p>
              )}
              {event.online.instructions === null ? null : <p>{event.online.instructions}</p>}
            </>
          )}
        </section>
      )}

      {topicNames.length === 0 && event.hosts.length === 0 ? null : (
        <section aria-labelledby="people-heading" className={glassPanel({ className: 'text-sm' })}>
          <h2 id="people-heading" className="type-h3">
            {t('page.hostsAndTopics')}
          </h2>
          {event.hosts.length === 0 ? null : (
            <ul className="flex flex-col gap-1">
              {event.hosts.map((host) => (
                <li key={`${host.role}:${host.userId ?? host.name}`}>
                  {host.name} · {t(`page.hostRole.${host.role}`)}
                </li>
              ))}
            </ul>
          )}
          {topicNames.length === 0 ? null : (
            <p className="flex flex-wrap gap-2">
              {topicNames.map((topic) => (
                <Badge key={topic.id} size="sm">
                  {topic.name}
                </Badge>
              ))}
            </p>
          )}
        </section>
      )}

      {theme.length === 0 ? null : (
        <section aria-labelledby="theme-heading" className={glassPanel()}>
          <h2 id="theme-heading" className="type-h3">
            {t('page.theme')}
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2" data-testid="event-theme">
            {theme.map((product) => {
              const image = themeImages.get(product.id);
              return (
                <li key={product.id} className={panelTile('flex-row items-center gap-3')}>
                  {image === undefined ? null : (
                    <img src={image.url} alt="" className="size-14 rounded object-cover" />
                  )}
                  <span className="flex flex-col text-sm">
                    <span className="font-semibold">{product.name}</span>
                    {product.priceMinor === null ? null : (
                      <span className="text-foreground-muted">
                        {formatMoney(product.priceMinor, product.currency, locale)}
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {venue === null && event.address === null && setupType === null ? null : (
        <section aria-labelledby="venue-heading" className={glassPanel({ className: 'text-sm' })}>
          <h2 id="venue-heading" className="type-h3">
            {t('page.venue')}
          </h2>
          {venue === null ? null : (
            <Link
              href={withTrafficSource(`/biz/${venue.slug}`, 'event')}
              className="font-semibold underline underline-offset-4"
              data-testid="event-venue"
            >
              {venue.name}
            </Link>
          )}
          {event.address === null ? null : <p>{event.address}</p>}
          {event.directions === null ? null : (
            <p className="text-foreground-muted">
              {t('page.directions', { directions: event.directions })}
            </p>
          )}
          {booking === null ? null : (
            <p data-testid="venue-booking">
              {t('page.booking', { status: t(`page.bookingStatus.${booking.status}`) })}
            </p>
          )}
          {setupType === null ? null : (
            <div className="flex flex-col gap-1" data-testid="venue-setup-summary">
              <h3 className="type-label">{t('page.venueSetup')}</h3>
              <p className="font-medium">{setupType.name}</p>
              {setupLines.length === 0 ? null : (
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                  {setupLines.map((line) => (
                    <div key={line.key} className="contents">
                      <dt className="text-foreground-muted">{line.label}</dt>
                      <dd>{line.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          )}
        </section>
      )}

      {occasion === null ? null : (
        <OccasionSummary
          occasion={occasion}
          currency={event.currency}
          locale={locale}
          editHref={organizer ? `/events/${encodeURIComponent(event.id)}/occasion` : null}
        />
      )}

      {guestInviteCap === null ? null : (
        <GuestInviteFriend csrf={csrf} eventId={event.id} cap={guestInviteCap} />
      )}

      {poll === null ? null : (
        <DatePollPanel csrf={csrf} poll={poll} timeZone={event.timezone ?? 'UTC'} />
      )}

      {results === null ? null : (
        <GameResultsPanel
          csrf={csrf}
          eventId={event.id}
          results={results}
          competitive={competitive}
        />
      )}

      {costShare === null ? null : (
        <section aria-labelledby="share-heading" className={glassPanel()}>
          <h2 id="share-heading" className="type-h3">
            {t('page.participants')}
          </h2>
          {costShare.scheme !== null && schemeHidesCostInputs(costShare.scheme) ? (
            <p className="text-sm">{t('costShare.rpsNotice')}</p>
          ) : null}
          {costShare.scheme === null ? (
            <p className="text-sm text-foreground-muted">{t('page.noScheme')}</p>
          ) : (
            <CostShareTable
              rows={costShare.rows.map((row) => ({
                id: row.party,
                name: row.name,
                role: t(`costShare.role.${row.role}`),
                percent: row.pct ?? 0,
                ...(row.status === null
                  ? {}
                  : {
                      // A Draft has invited nobody yet (prod walk, 2026-11-23).
                      status: t(
                        state === 'Draft' && row.status === 'Invited'
                          ? 'costShare.notSent'
                          : `costShare.status.${row.status}`,
                      ),
                    }),
              }))}
              totalMinor={costShare.estimate.effectiveMinor}
              currency={costShare.estimate.currency}
              scheme={costShare.scheme}
              locale={locale}
            />
          )}
        </section>
      )}

      {organizer && costShare === null && participants.length > 0 ? (
        <section aria-labelledby="list-heading" className={glassPanel({ className: 'text-sm' })}>
          <h2 id="list-heading" className="type-h3">
            {t('page.participants')}
          </h2>
          <ul className="flex flex-col gap-1">
            {participants.map((participant) => (
              <li key={participant.id}>
                {participant.name} · {t(`participants.status.${participant.status}`)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {settings === null ? null : (
        <RegistrationAnswersProvider
          questions={settings.questions}
          restrictedQuestionIds={settings.restrictedQuestionIds}
          saved={rsvp?.answers ?? []}
        >
          <section aria-labelledby="rsvp-heading" className={glassPanel()}>
            <h2 id="rsvp-heading" className="type-h3">
              {t('page.rsvp.heading')}
            </h2>
            {settings.placesLeft === null ? null : (
              <p className="text-sm text-foreground-muted">
                {t('page.rsvp.placesLeft', { n: settings.placesLeft })}
              </p>
            )}
            {/*
             * P100j: the registration form, answered once above both the RSVP and
             * a waitlist claim — each carries the answers (see
             * `registration-questions.tsx`). Questions this person's region does
             * not let the event ask them are left out.
             */}
            {signedIn ? <RegistrationQuestions /> : null}
            {signedIn ? (
              <RsvpPanel
                csrf={csrf}
                eventId={event.id}
                current={rsvp?.status ?? null}
                maxGuests={settings.maxGuests}
              />
            ) : (
              <p className="text-sm">{t('page.rsvp.signIn')}</p>
            )}

            {/*
             * The queue, where the event takes one. Drawn beside the RSVP rather
             * than instead of it: `waitlist_not_full` is the ordinary answer
             * while there is room, so a panel that appeared only at
             * `placesLeft === 0` would flicker in and out as other people
             * answered — and would be missing at the one moment somebody who
             * had been offered a place came back to claim it (their entry
             * survives the event filling and emptying again).
             */}
            {settings.waitlistEnabled && signedIn ? (
              <div className="flex flex-col gap-2 border-t border-border pt-4">
                <h3 className="type-label">{t('page.waitlist.heading')}</h3>
                <WaitlistPanel
                  csrf={csrf}
                  eventId={event.id}
                  entry={queueEntry}
                  maxGuests={settings.maxGuests}
                  waitingCount={settings.waitlistCount}
                  now={new Date().getTime()}
                  locale={locale}
                />
              </div>
            ) : null}

            {/* The code to show at the door, for somebody who said Yes. */}
            {rsvp?.status === 'going' ? (
              <Button asChild variant="secondary" size="sm" className="self-start">
                <Link href={myTicketHref(event.id)}>{t('page.rsvp.showCode')}</Link>
              </Button>
            ) : null}
          </section>
        </RegistrationAnswersProvider>
      )}

      {/*
       * Tickets, where the organizer said the event is paid. A refusal
       * (`ticketing_unavailable` in a country where the flag is off) is a
       * sentence rather than a Buy button that would 409 — and `null`, which
       * is "nothing on sale yet", is left out entirely.
       */}
      {tiers === null || ticketsRefused(tiers) || tiers.length === 0 ? null : (
        <section aria-labelledby="tickets-heading" className={glassPanel()}>
          <h2 id="tickets-heading" className="type-h3">
            {t('page.tickets.heading')}
          </h2>
          <p className="text-sm text-foreground-muted">
            {t('page.tickets.from', {
              price: formatMoney(
                Math.min(...tiers.map((tier) => tier.priceMinor)),
                tiers[0]?.currency ?? event.currency,
                locale,
              ),
            })}
          </p>
          <Button asChild size="sm" className="self-start">
            <Link href={buyTicketsHref(event.id)}>{t('page.tickets.buy')}</Link>
          </Button>
        </section>
      )}

      {fundraising === null || givingRefused(fundraising) ? null : (
        <FundraisingSection
          csrf={csrf}
          eventId={event.id}
          view={fundraising}
          donors={donors === null || givingRefused(donors) ? null : donors}
          locale={locale}
          signedIn={signedIn}
          donated={query['donated'] === '1'}
          now={new Date()}
          pagePath={pagePath}
        />
      )}

      {published ? (
        <section aria-labelledby="photos-heading" className={glassPanel()}>
          <h2 id="photos-heading" className="type-h3">
            {t('page.photos.heading')}
          </h2>
          <p className="text-sm text-foreground-muted">
            {t('page.photos.count', { n: event.album?.photoCount ?? photoList.length })}
          </p>
          {photoList.length === 0 ? null : (
            <PhotoGallery photos={photoList} headingLevel={3} safety={photoSafety} />
          )}
          {event.album?.canContribute === true ? <PhotoUpload eventId={event.id} /> : null}
        </section>
      ) : null}

      {published ? (
        <section aria-labelledby="reviews-heading" className={glassPanel()}>
          <h2 id="reviews-heading" className="type-h3">
            {t('page.reviews.heading')}
          </h2>
          {event.reviewComposer?.shown === true ? (
            <ReviewComposer
              csrf={csrf}
              entityType="event"
              entityId={event.id}
              existing={mine}
              returnTo={pagePath}
            />
          ) : event.reviewComposer?.reason == null ? null : (
            <p className="text-sm text-foreground-muted" data-testid="review-composer-reason">
              {t(`page.reviews.reason.${event.reviewComposer.reason}`)}
            </p>
          )}
          <ReviewList
            csrf={csrf}
            reviews={reviewPage.items}
            total={reviewPage.total}
            summary={summary}
            images={reviewImages}
            reportReasons={reasons}
            signedIn={signedIn}
            myReviewId={mine?.id ?? null}
            sort="default"
            basePath={pagePath}
            locale={locale}
          />
        </section>
      ) : null}

      {/* TASK-094a · `ADS-1`'s event-page placement; never this event itself. */}
      {published ? (
        <AdSlot
          placement="event_page"
          pageSubjectId={event.id}
          categoryId={event.categoryId ?? undefined}
          locationId={event.locationId ?? undefined}
        />
      ) : null}

      {published ? (
        <section aria-labelledby="comments-heading" className={glassPanel()}>
          <h2 id="comments-heading" className="type-h3">
            {t('page.comments.heading', { n: comments.total })}
          </h2>
          {signedIn ? <CommentForm csrf={csrf} eventId={event.id} /> : null}
          {comments.items.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('page.comments.empty')}</p>
          ) : (
            <ul className="flex flex-col gap-4">
              {comments.items.map((comment) => (
                <li key={comment.id} className={panelTile('gap-2')}>
                  <p className="text-xs text-foreground-muted">
                    {comment.author?.displayName ?? t('page.comments.someone')}
                  </p>
                  <p className="whitespace-pre-line text-sm">
                    {comment.body ?? t('page.comments.removed')}
                  </p>
                  {(replies.get(comment.id) ?? []).length === 0 ? null : (
                    <ul className="flex flex-col gap-2 border-l border-border pl-3">
                      {(replies.get(comment.id) ?? []).map((reply) => (
                        <li key={reply.id} className="text-sm">
                          <span className="text-xs text-foreground-muted">
                            {reply.author?.displayName ?? t('page.comments.someone')}:{' '}
                          </span>
                          {reply.body ?? t('page.comments.removed')}
                        </li>
                      ))}
                    </ul>
                  )}
                  {signedIn && comment.canReply ? (
                    <details>
                      <summary className="cursor-pointer text-xs">
                        {t('page.comments.reply')}
                      </summary>
                      <CommentForm csrf={csrf} eventId={event.id} parentId={comment.id} />
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </article>
  );
}
