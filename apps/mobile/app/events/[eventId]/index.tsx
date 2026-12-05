/**
 * The event page — `/events/:eventId` (`EVT-6`, `EVT-9`, `CS-3`, `RSVP-1`).
 *
 * Also where `jeiger://events/:id` and `https://jeiger.com/events/:id` land:
 * `buildDeepLinks` renders that path for several notification templates, and
 * `pathFromDeepLink` allows it, so this route has to exist for a push about an
 * event to open anything at all.
 *
 * ## The page shows what the viewer is, and asks the API what that is
 *
 * `GET /events/:eventId` answers the organizer shape to somebody who may edit
 * and the public shape to everybody else (`isOrganizerEvent` is the test), and
 * `GET /events/:eventId/cost-share` and `…/invitation` each answer `null` for a
 * viewer they are not for. So the sections here appear because the server sent
 * something, never because this screen decided who somebody is — which is the
 * same rule `apps/web`'s event page follows and the reason neither needs a role
 * check in client code.
 *
 * ## RSVPs and cost shares are different questions, and only one is ever asked
 *
 * `eventTypeTakesRsvps` is explicit in the contract: a Date Event and a Meetup
 * Event are attended through `event_participants` and negotiated through the
 * cost share, so an RSVP beside that list would be a second answer to "are you
 * coming" that the cost share never sees. `rsvpSettings` answers `null` for
 * those kinds anyway; this screen draws whichever section the server filled in.
 *
 * ## Who pays after the match (TASK-211b · `RPS-5`, PRD §12 q1338)
 *
 * After a Rock-Paper-Scissors match the loser is asked whether they will pay,
 * here until it is answered, so the pop-up follows the loser off the play
 * screen. Asked only where the web asks it — a Date Event still
 * `PartiallyAccepted`, for one of its two people — and the API says whether
 * this viewer is asked, choosing or waiting.
 */

import { useCallback, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  GUEST_INVITES_DEFAULT,
  LISTED_RSVP_STATUSES,
  answerDraftOf,
  formatEventWhen,
  isOfficialEventType,
  isOrganizerEvent,
  registrationAnswersOf,
  type AnswerDraft,
  type CostShareView,
  type DatePollView,
  type EventVisibility,
  type GameResultList,
  type FormAnswerValue,
  type DateShare,
  type EventState,
  type EventOccasionWrite,
  type EventView,
  type InvitationStyleView,
  type EventWaitlistEntryView,
  type InvitationView,
  type RsvpResponse,
  type RsvpSettingsView,
  type RpsPaymentView,
  type RsvpView,
} from '@jeiger/contracts';
import {
  Badge,
  Button,
  CostShareTable,
  GlassSurface,
  InvitationStyleBanner,
  useTheme,
} from '@jeiger/ui-native';

import { AdSlot } from '@/components/ads/AdSlot';
import { OccasionDetails } from '@/components/OccasionDetails';
import {
  DatePollCard,
  GameScoresCard,
  GuestInviteCard,
  VisibilityPanel,
} from '@/components/events/OccasionExtras';
import { RegistrationQuestions } from '@/components/events/RegistrationQuestions';
import { EventShareQrPanel } from '@/components/events/EventShareQrPanel';
import { ShareDatePanel } from '@/components/events/ShareDatePanel';
import { WaitlistPanel } from '@/components/events/WaitlistPanel';
import { FundraisingCard } from '@/components/giving/FundraisingCard';
import { RpsPaymentSheet } from '@/components/play/RpsPaymentSheet';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { isRefused, myWaitlistEntry, ticketTiers } from '@/lib/api/attendance';
import { describeError } from '@/lib/api/describe';
import * as events from '@/lib/api/events';
import * as extras from '@/lib/api/event-occasion-extras';
import { eventKindLabel } from '@/lib/create-kind';
import { myFlagsOf } from '@/lib/api/flags';
import { myInvitation } from '@/lib/api/invitations';
import { rpsPayment } from '@/lib/api/rps-payment';
import { dateShare } from '@/lib/api/share-date';
import { answerProblemOf, ANSWER_PROBLEM_COPY, type AnswerProblem } from '@/lib/registration-copy';
import { useSession } from '@/lib/session/use-session';

export default function EventScreen() {
  const theme = useTheme();
  const session = useSession();
  const { eventId } = useLocalSearchParams<{ eventId: string }>();

  const [event, setEvent] = useState<EventView | null>(null);
  const [share, setShare] = useState<CostShareView | null>(null);
  const [invitation, setInvitation] = useState<InvitationView | null>(null);
  const [settings, setSettings] = useState<RsvpSettingsView | null>(null);
  const [rsvp, setRsvp] = useState<RsvpView | null>(null);
  /* P86c · the queue this viewer is in, and whether anything is on sale. */
  const [queueEntry, setQueueEntry] = useState<EventWaitlistEntryView | null>(null);
  const [onSale, setOnSale] = useState(false);
  const [liveShare, setLiveShare] = useState<DateShare | null>(null);
  const [payment, setPayment] = useState<RpsPaymentView | null>(null);
  /* TASK-172 · `EVT-15`: a Meetup's Invitation Style, when it has one. */
  const [look, setLook] = useState<InvitationStyleView | null>(null);
  /** TASK-251b · a party's or a game's details; `null` for a plain event. */
  const [occasion, setOccasion] = useState<EventOccasionWrite | null>(null);
  /** TASK-264 · `EVT-24`: who can find it (hosts), a poll, scores, a going guest's invites. */
  const [visibility, setVisibility] = useState<EventVisibility | null>(null);
  const [poll, setPoll] = useState<DatePollView | null>(null);
  const [results, setResults] = useState<GameResultList | null>(null);
  const [inviteCap, setInviteCap] = useState<number | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /*
   * P100j · the registration form's answers, by question: Going, Maybe and a
   * waitlist claim all send them, so the screen holds them rather than the card.
   */
  const [draft, setDraft] = useState<AnswerDraft>({});
  const [answerProblem, setAnswerProblem] = useState<AnswerProblem | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [shareQr, setShareQr] = useState(false);
  const [busy, setBusy] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    if (eventId === undefined) return;
    try {
      /*
       * The event is the page's subject; the four beside it each own a section,
       * and a refusal of one must not turn the page into an error state. Each
       * degrades to "this section is not for you", which is what a `null`
       * already means here.
       */
      const [next, terms, mine, open, answer, queued, style, flags] = await Promise.all([
        events.event(eventId),
        events.costShare(eventId).catch(() => null),
        myInvitation(eventId).catch(() => null),
        events.rsvpSettings(eventId).catch(() => null),
        events.myRsvp(eventId).catch(() => null),
        myWaitlistEntry(eventId).catch(() => null),
        events.invitationStyle(eventId),
        // TASK-174 · `EVT-13`: the share QR.
        myFlagsOf(['event_share_qr']),
      ]);
      setShareQr(flags.event_share_qr);
      setEvent(next);
      setLook(style.style);
      setShare(terms);
      setInvitation(mine);
      setSettings(open);
      setRsvp(answer);
      // What was stored is what the person edits next.
      setDraft(answerDraftOf(answer?.answers ?? []));
      setQueueEntry(queued);
      /*
       * Only where the organizer said the event charges (`isPaid`), and only
       * to decide whether to draw a link: a refusal or an empty list both mean
       * "no Buy button", and the Buy screen says which it was.
       */
      const tiers =
        next !== null && next.isPaid ? await ticketTiers(next.id).catch(() => null) : null;
      setOnSale(tiers !== null && !isRefused(tiers) && tiers.length > 0);
      // P73 · Share Date: read only where the panel will be drawn (see below).
      const state =
        next === null ? null : isOrganizerEvent(next) ? next.state : (terms?.state ?? null);
      setLiveShare(
        next !== null && shareable(next, state, terms !== null)
          ? await dateShare(next.id).catch(() => null)
          : null,
      );
      setPayment(
        next !== null && asksWhoPays(next, state, terms !== null)
          ? await rpsPayment(next.id).catch(() => null)
          : null,
      );
      // Never fatal: a party's details are an extra on the page.
      const details =
        next !== null && next.type === 'meetup'
          ? await Promise.resolve()
              .then(async () => events.occasion(next.id))
              .catch(() => null)
          : null;
      setOccasion(details);
      // TASK-264: each extra is its own section, and a refusal hides only it.
      const meetup = next !== null && next.type === 'meetup';
      const [seen, dates, scores, myGuest] = await Promise.all([
        meetup ? extras.visibility(next.id).catch(() => null) : null,
        details?.occasion === 'party' && next !== null
          ? extras.datePoll(next.id).catch(() => null)
          : null,
        details?.occasion === 'game' && next !== null
          ? extras.gameResults(next.id).catch(() => null)
          : null,
        details?.occasion === 'party' && details.details.guestsCanInvite === true && next !== null
          ? extras.myMeetupGuest(next.id).catch(() => null)
          : null,
      ]);
      setVisibility(seen);
      setPoll(dates);
      setResults(scores);
      setInviteCap(
        details?.occasion === 'party' &&
          (myGuest?.status === 'going' || myGuest?.status === 'approved')
          ? (details.details.guestInviteMax ?? GUEST_INVITES_DEFAULT)
          : null,
      );
      setFailure(null);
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

  /** The answers asked of this person now (`registrationAnswersOf`): what Going and a claim send. */
  const answers = useMemo(
    () =>
      settings === null
        ? []
        : registrationAnswersOf(settings.questions, draft, new Set(settings.restrictedQuestionIds)),
    [settings, draft],
  );
  const setAnswer = useCallback((fieldId: string, value: FormAnswerValue): void => {
    setDraft((current) => ({ ...current, [fieldId]: value }));
    setAnswerProblem((current) => (current?.fieldId === fieldId ? null : current));
  }, []);

  const respond = useCallback(
    async (answer: RsvpResponse | 'not_going'): Promise<void> => {
      if (eventId === undefined) return;
      setBusy(true);
      try {
        await events.setRsvp(eventId, answer, 0, answer === 'not_going' ? [] : answers);
        setAnswerProblem(null);
        await read();
      } catch (caught) {
        const named = answerProblemOf(caught);
        setAnswerProblem(named);
        setFailure(named === null ? describeError(caught) : ANSWER_PROBLEM_COPY[named.code]);
      } finally {
        setBusy(false);
      }
    },
    [eventId, read, answers],
  );

  if (!loaded) {
    return (
      <Screen testID="event-screen">
        <ScreenHeader title="Event" />
        <Loading />
      </Screen>
    );
  }

  if (event === null) {
    return (
      <Screen testID="event-screen">
        <ScreenHeader title="Event" />
        <ErrorState
          message={failure ?? 'That event could not be found, or it is not yours to see.'}
          onRetry={() => void read()}
        />
      </Screen>
    );
  }

  const when = formatEventWhen(event, 'en-GB');
  const organizer = isOrganizerEvent(event);
  /*
   * P88f · PRD §12 q703: an official event is the platform's, so it reads as run
   * by JEIGER Community. `organizerUserId` names whichever staff member created
   * it and is never presented as its host, and the Boost is not offered: the API
   * refuses to let a staff member pay for the platform's event (q701).
   */
  const official = isOfficialEventType(event.type);
  const state = organizer ? event.state : (share?.state ?? null);

  return (
    <Screen scroll insetBottom testID="event-screen">
      <ScreenHeader
        title={event.title ?? 'Untitled event'}
        subtitle={eventKindLabel(event.type, occasion?.occasion, official)}
        right={organizer ? <Badge state={event.state} size="sm" /> : undefined}
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        {look === null || event.type !== 'meetup' ? null : (
          <InvitationStyleBanner
            look={look}
            title={event.title ?? 'Untitled event'}
            posterLabel={`Poster for ${event.title ?? 'this event'}`}
          />
        )}
        {failure === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            testID="event-error"
            style={{ ...theme.type.bodySm, color: theme.colors.danger }}
          >
            {failure}
          </Text>
        )}

        {payment === null ? null : (
          <RpsPaymentSheet
            view={payment}
            onChanged={(next) => {
              // An answer can confirm or cancel the date, so the whole screen re-reads.
              if (next !== null) setPayment(next);
              void read();
            }}
          />
        )}

        <GlassSurface testID="event-summary">
          <View style={{ gap: theme.space[2] }}>
            {official ? (
              <Text
                testID="event-official-host"
                style={{ ...theme.type.title, color: theme.colors.foreground }}
              >
                Run by JEIGER Community
              </Text>
            ) : null}
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
              {when ?? 'No time set yet'}
            </Text>
            {event.address === null ? null : (
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {event.address}
              </Text>
            )}
            {event.description === null ? null : (
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {event.description}
              </Text>
            )}
            {event.hosts.length === 0 ? null : (
              <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                {`Hosted by ${event.hosts.map((host) => host.name).join(', ')}`}
              </Text>
            )}
            {event.cancelledAt === null ? null : (
              <Text style={{ ...theme.type.bodySm, color: theme.colors.danger }}>
                {`Cancelled${event.cancelReason === null ? '' : `: ${event.cancelReason}`}`}
              </Text>
            )}
          </View>
        </GlassSurface>

        {occasion === null || event === null ? null : (
          <OccasionDetails occasion={occasion} currency={event.currency} />
        )}

        {inviteCap === null ? null : <GuestInviteCard eventId={event.id} cap={inviteCap} />}
        {poll === null ? null : (
          <DatePollCard
            key={poll.options.map((option) => String(option.mine)).join(',')}
            poll={poll}
            timeZone={event.timezone ?? 'UTC'}
            onChanged={() => void read()}
          />
        )}
        {results === null ? null : (
          <GameScoresCard
            eventId={event.id}
            results={results}
            competitive={occasion?.occasion === 'game' && occasion.details.competitive === true}
            onChanged={() => void read()}
          />
        )}
        {visibility === null ? null : (
          <VisibilityPanel
            key={visibility}
            eventId={event.id}
            saved={visibility}
            onChanged={() => void read()}
          />
        )}

        {/* The online bundle is `EventOnlineAccess`'s decision, already made by
            the server: the link is present only for a viewer it admits, and
            `linkHidden` says so for everybody else. */}
        {event.online === null ? null : (
          <GlassSurface testID="event-online">
            <View style={{ gap: theme.space[2] }}>
              <Badge tone="uv" size="sm">
                {event.format === 'hybrid' ? 'Online and in person' : 'Online'}
              </Badge>
              {event.online.url === null ? (
                <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                  The joining link is shown to people who are going, nearer the time.
                </Text>
              ) : (
                <Text selectable style={{ ...theme.type.mono, color: theme.colors.foreground }}>
                  {event.online.url}
                </Text>
              )}
            </View>
          </GlassSurface>
        )}

        {share === null || share.scheme === null || share.rows.length === 0 ? null : (
          <CostShareTable
            rows={share.rows.map((row) => ({
              id: row.party,
              name: row.name,
              role: row.role,
              percent: row.pct ?? 0,
              ...(row.status === null ? {} : { status: row.status }),
            }))}
            totalMinor={share.estimate.effectiveMinor}
            currency={share.estimate.currency}
            scheme={share.scheme}
            testID="event-cost-share"
          />
        )}

        {invitation === null ? null : (
          <Button
            fullWidth
            onPress={() => router.push(`/events/${encodeURIComponent(event.id)}/invitation`)}
            testID="event-open-invitation"
          >
            {invitation.form.actions.length === 0 ? 'Your invitation' : 'Answer your invitation'}
          </Button>
        )}

        {settings === null ? null : (
          <GlassSurface testID="event-rsvp">
            <View style={{ gap: theme.space[3] }}>
              <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
                Are you going?
              </Text>
              {settings.placesLeft === null ? null : (
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  {`${String(settings.placesLeft)} places left`}
                </Text>
              )}
              <RegistrationQuestions
                fields={settings.questions}
                restrictedQuestionIds={settings.restrictedQuestionIds}
                draft={draft}
                problem={answerProblem}
                onChange={setAnswer}
              />
              <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
                <Button
                  size="sm"
                  variant={rsvp?.status === 'going' ? 'primary' : 'secondary'}
                  onPress={() => void respond('going')}
                  disabled={busy}
                  testID="rsvp-going"
                  style={{ flex: 1 }}
                >
                  Going
                </Button>
                <Button
                  size="sm"
                  variant={rsvp?.status === 'maybe' ? 'primary' : 'secondary'}
                  onPress={() => void respond('maybe')}
                  disabled={busy}
                  testID="rsvp-maybe"
                  style={{ flex: 1 }}
                >
                  Maybe
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => void respond('not_going')}
                  disabled={busy || rsvp === null}
                  testID="rsvp-not-going"
                  style={{ flex: 1 }}
                >
                  Can’t go
                </Button>
              </View>

              {/*
               * The queue, where the event takes one. Beside the answer rather
               * than instead of it: `waitlist_not_full` is the ordinary reply
               * while there is room, so a panel that appeared only at
               * `placesLeft === 0` would come and go as other people answered
               * — and would be missing at the one moment somebody offered a
               * place came back to claim it.
               */}
              {settings.waitlistEnabled ? (
                <WaitlistPanel
                  eventId={event.id}
                  entry={queueEntry}
                  waitingCount={settings.waitlistCount}
                  answers={answers}
                  onAnswerRefused={setAnswerProblem}
                  onChanged={() => void read()}
                />
              ) : null}

              {rsvp?.status === 'going' ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => router.push(`/events/${encodeURIComponent(event.id)}/ticket`)}
                  testID="event-show-code"
                >
                  Show your code
                </Button>
              ) : null}

              {/*
                §11 row 14's Instant Match (`EVT-10`, P87c's API). Offered to
                anybody on the attendee list — `LISTED_RSVP_STATUSES`, which is
                what `EventAttendanceRegistry.attendingAmong` answers on, so the
                control is drawn exactly where the API would accept a scan.

                Everything else is the API's: the `instant_match` flag, Date
                Mode, the event's kind and the window around it. A button that
                predicted any of those would be a second opinion on a rule with
                one owner, and would go stale the moment an administrator
                changed the config row this app cannot read.

                Deliberately **not** beside "Show your code" in words or in
                wording: that code admits you at a door and this one introduces
                you to somebody.
              */}
              {rsvp !== null && LISTED_RSVP_STATUSES.includes(rsvp.status) ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => router.push(`/events/${encodeURIComponent(event.id)}/dating-code`)}
                  testID="event-instant-match"
                >
                  Instant Match
                </Button>
              ) : null}
            </View>
          </GlassSurface>
        )}

        {/* Tickets, where the organizer said the event charges and something is on sale. */}
        {onSale ? (
          <Button
            variant="secondary"
            onPress={() => router.push(`/events/${encodeURIComponent(event.id)}/buy`)}
            testID="event-buy-tickets"
          >
            Buy tickets
          </Button>
        ) : null}

        {/* TASK-103c · `RSVP-5` — a fundraising event's campaign: totals, donors, pledges. */}
        {event.type === 'fundraising' ? (
          <FundraisingCard
            eventId={event.id}
            signedIn={session.status === 'signed-in'}
            onSignIn={() => router.push('/(auth)/login')}
          />
        ) : null}

        {/* TASK-174 · `EVT-13`: the public link as a QR; a draft has nothing to share. */}
        {shareQr && event.status === 'published' ? <EventShareQrPanel eventId={event.id} /> : null}

        {shareable(event, state, share !== null) ? (
          <ShareDatePanel key={liveShare?.id ?? 'none'} eventId={event.id} initial={liveShare} />
        ) : null}

        {organizer ? (
          <View style={{ gap: theme.space[2] }}>
            <Button
              variant="secondary"
              fullWidth
              onPress={() => router.push(`/events/${encodeURIComponent(event.id)}/edit`)}
              testID="event-edit"
            >
              Edit this event
            </Button>
            <Button
              variant="secondary"
              fullWidth
              onPress={() => router.push(`/events/${encodeURIComponent(event.id)}/responses`)}
              testID="event-responses"
            >
              Responses
            </Button>
            {/*
              §11 row 12's Event Boost (`EVT-10`, P87a's API). In the organizer
              block because `assertOrganizerOwned` admits the organizer alone
              (q660) — spending on an event is not the same permission as
              editing it. The screen asks the two flags for itself, because the
              routes it reads do not ask them (P82b), and says so when they are
              off rather than vanishing: an organizer who came looking for this
              deserves to be told it is not running here.
            */}
            {official ? null : (
              <Button
                variant="secondary"
                fullWidth
                onPress={() => router.push(`/events/${encodeURIComponent(event.id)}/boost`)}
                testID="event-boost"
              >
                Boost this event
              </Button>
            )}
          </View>
        ) : null}

        {/*
          TASK-094h · `ADS-1`'s event-page placement, as on the web (P94a): a
          published event only, and never this event itself.
        */}
        {event.status === 'published' ? (
          <AdSlot
            placement="event_page"
            pageSubjectId={event.id}
            categoryId={event.categoryId ?? undefined}
            locationId={event.locationId ?? undefined}
          />
        ) : null}
      </View>
    </Screen>
  );
}

/** Where the web's event page asks who pays after the match (TASK-211b). */
function asksWhoPays(event: EventView, state: EventState | null, hasTerms: boolean): boolean {
  return (
    event.type === 'date' && state === 'PartiallyAccepted' && (isOrganizerEvent(event) || hasTerms)
  );
}

/**
 * P73 · `DATE-6` Share Date is offered to the two daters of a confirmed Date
 * Event — the organizer, or an invitee with a cost-share view — exactly the
 * web's condition (P72). The API re-checks `shareDateEligibility` and the
 * `share_date` flag on the write, so this only decides whether to draw.
 */
function shareable(event: EventView, state: EventState | null, hasTerms: boolean): boolean {
  return (
    event.type === 'date' &&
    state === 'Confirmed' &&
    event.startsAt !== null &&
    (isOrganizerEvent(event) || hasTerms)
  );
}
