/**
 * One inbox thread (`INB-1`, feature map §24).
 *
 * ## Two reads, two routes, and the split is the API's
 *
 * The thread header and its lead status come from
 * `/businesses/:id/inbox/:conversationId`, which is business-scoped and gated
 * at `permission.inbox.manage`. The messages come from
 * `/conversations/:id/messages`, which is the same route the consumer app uses
 * — because a message is a message, and a second messaging read path would be
 * two queries over one Cassandra table with one chance of agreeing.
 *
 * Opening the thread re-syncs the participant rows with the business's current
 * team, so somebody who joined yesterday can answer today. That happens at the
 * API on the header read, which is why it is not `Promise.all`-ed with the
 * messages: the messages read has to see the participation the header read
 * establishes.
 *
 * ## What the thread is *about* decides what sits above the messages
 *
 * `subjectType` on the header says whether this is a venue request, a
 * theme-product notice, or an ordinary message — so the page renders the right
 * thing without a second lookup to find out which. P54 puts:
 *
 * - **a venue request** — the booking card and PDD §8.5's three decisions. The
 *   decisions need `permission.reservation.manage`, which is *not* the
 *   permission that got somebody into this thread (PRD §12 q231): a Customer
 *   Service account reads the facts and is told, in a sentence naming the
 *   permission, that answering is somebody else's. A button that 403s would be
 *   worse than no button.
 * - **a tournament's request** (TASK-247c, q1417) — the request card and its
 *   Accept / Decline, read from the venue's tournament-holds list (its own
 *   wire: a tournament's booking names no event), under the same
 *   `permission.reservation.manage` rule as a venue request.
 * - **a theme notice** — a line saying there is nothing to answer. Nothing in
 *   the documents lets a shop refuse to be somebody's party theme, and
 *   inventing a refusal would give it a veto (PRD §12 q230).
 *
 * The booking read is `permission.reservation.manage` at the API, so it is only
 * attempted for somebody who holds it — otherwise the page would carry a
 * `forbidden` notice for a panel it was never going to draw.
 *
 * ## Oldest first
 *
 * The API pages newest-first from a clustering key, which is how the storage is
 * ordered and how "the latest fifty" is asked for. A thread *reads* oldest
 * first, so the page reverses what it got rather than asking for an ordering
 * the table does not have.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { BUSINESS_THREAD_SUBJECT_TYPES } from '@jeiger/contracts';

import { BookingActions } from '@/components/bookings/booking-actions';
import { BookingCard } from '@/components/bookings/booking-card';
import { TournamentHoldActions } from '@/components/bookings/tournament-hold-actions';
import { TournamentHoldCard } from '@/components/bookings/tournament-hold-card';
import { CsrfField } from '@/components/csrf-field';
import { MessageList, ReplyComposer, ThreadStatusControls } from '@/components/inbox/thread-view';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { bookingActionCopy } from '@/lib/booking-copy';
import { can } from '@/lib/membership';
import { businessDetail } from '@/lib/server/business';
import { messages, thread } from '@/lib/server/inbox';
import { savedReplies } from '@/lib/server/inbox-automation';
import { membership, viewerId } from '@/lib/server/memberships';
import {
  tournamentHolds,
  venueBooking,
  venueBookingUnits,
  venueBookings,
} from '@/lib/server/venue-bookings';
import { tournamentHoldActionCopy } from '@/lib/tournament-hold-copy';
import { tournamentHoldOutcomeOf, type TournamentHoldOutcome } from '@/lib/tournament-holds';

const INBOX = 'permission.inbox.manage';
const DECIDE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('inbox');
  return { title: t('title') };
}

export default async function ThreadPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; conversationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, conversationId }, query] = await Promise.all([params, searchParams]);
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('inbox')]);
  if (mine === undefined) notFound();
  if (!can(mine, INBOX)) return <PermissionRequired permission={INBOX} />;

  // Sequential on purpose — see the header.
  const header = await thread(businessId, conversationId);
  if (!header.ok && header.reason === 'not_found') notFound();

  const [timeline, viewer, replies] = await Promise.all([
    messages(conversationId),
    viewerId(),
    // TASK-332: an unreadable list is an empty picker, never a broken thread.
    savedReplies(businessId),
  ]);

  const subjectType = header.ok ? header.data.subjectType : null;
  const subjectId = header.ok ? header.data.subjectId : null;
  const mayDecide = can(mine, DECIDE);

  return (
    <>
      <PageHeader
        title={header.ok ? (header.data.title ?? t('title')) : t('title')}
        description={t('subtitle')}
      />

      {/*
        `AI-1`/P84b's lead summary, above the thread it summarises (feature
        map §33). It is the one thing on this page written *for* the reader
        rather than by somebody — a précis of the request, for the person
        deciding whether to quote — so it says so and sits before the messages
        rather than among them.

        `null` is every thread that is not a service lead, every deployment
        with `ai_lead_summaries` or `ai.enabled` off, and every lead whose
        model call refused; the API collapses all of them, because the reader
        can act on none of them. A thread with none renders no panel at all,
        rather than an empty one.
      */}
      {header.ok && header.data.aiSummary !== null ? (
        <Panel title={t('aiSummary.title')}>
          <p className="text-sm whitespace-pre-line" data-testid="lead-ai-summary">
            {header.data.aiSummary}
          </p>
          <p className="type-caption mt-2 text-foreground-subtle">{t('aiSummary.body')}</p>
        </Panel>
      ) : null}

      {subjectType === BUSINESS_THREAD_SUBJECT_TYPES.venueBooking && subjectId !== null ? (
        <VenueRequestPanel businessId={businessId} bookingId={subjectId} mayDecide={mayDecide} />
      ) : null}

      {subjectType === BUSINESS_THREAD_SUBJECT_TYPES.tournamentHold && subjectId !== null ? (
        <TournamentHoldPanel
          businessId={businessId}
          bookingId={subjectId}
          conversationId={conversationId}
          mayDecide={mayDecide}
          done={tournamentHoldOutcomeOf(query['done'])}
        />
      ) : null}

      {subjectType === BUSINESS_THREAD_SUBJECT_TYPES.themeNotice ? (
        <Panel title={t('themeNotice.title')}>
          <p className="text-sm text-foreground-muted" data-testid="theme-notice">
            {t('themeNotice.body')}
          </p>
        </Panel>
      ) : null}

      {header.ok ? (
        <ThreadStatusControls
          businessId={businessId}
          conversationId={conversationId}
          status={header.data.status}
          csrfField={<CsrfField />}
        />
      ) : (
        <ReadNotice reason={header.reason} />
      )}

      <Panel title={t('title')}>
        {timeline.ok ? (
          <MessageList
            // Reversed: the API pages newest-first from the clustering key.
            messages={timeline.data.items.toReversed()}
            viewerId={viewer ?? ''}
          />
        ) : (
          <ReadNotice reason={timeline.reason} />
        )}
      </Panel>

      <Panel title={t('reply')}>
        <ReplyComposer
          businessId={businessId}
          conversationId={conversationId}
          csrfField={<CsrfField />}
          savedReplies={replies.ok ? replies.data.items : []}
        />
      </Panel>
    </>
  );
}

/**
 * The booking behind a Venue request thread, with its decisions.
 *
 * Kept out of the page body because the reads it needs are gated on a
 * *different* permission from the thread, and a page that fetched them
 * unconditionally would carry a `forbidden` notice for somebody who was never
 * meant to see this panel at all.
 */
async function VenueRequestPanel({
  businessId,
  bookingId,
  mayDecide,
}: {
  readonly businessId: string;
  readonly bookingId: string;
  readonly mayDecide: boolean;
}): Promise<React.JSX.Element | null> {
  const t = await getTranslations('bookings');

  if (!mayDecide) {
    return (
      <Panel title={t('request')}>
        <p className="text-sm text-foreground-muted" data-testid="booking-permission-required">
          {t('needsPermission', { permission: DECIDE })}
        </p>
      </Panel>
    );
  }

  const [found, detail] = await Promise.all([
    venueBooking(businessId, bookingId),
    businessDetail(businessId),
  ]);
  if (!found.ok) {
    return (
      <Panel title={t('request')}>
        <ReadNotice reason={found.reason} />
      </Panel>
    );
  }

  const booking = found.data;
  const timezone = detail.ok ? detail.data.timezone : null;
  const capacity = detail.ok ? (detail.data.venueCapacity ?? null) : null;
  // Everything overlapping this slot — what the capacity view counts against.
  const overlapping = await venueBookings(businessId, {
    from: booking.slotStart,
    to: booking.slotEnd,
  });

  return (
    <Panel title={t('request')} description={t('decideHint')}>
      <div className="space-y-6">
        <BookingCard
          booking={booking}
          pageBookings={overlapping.ok ? overlapping.data.items : [booking]}
          capacity={capacity}
          timezone={timezone}
        />
        <BookingActions
          booking={booking}
          businessId={businessId}
          timezone={timezone ?? 'UTC'}
          csrfField={<CsrfField />}
          copy={await bookingActionCopy()}
          unitChoices={await venueBookingUnits(businessId, booking.id)}
        />
      </div>
    </Panel>
  );
}

/**
 * A tournament's request behind a Tournament request thread (TASK-247c, q1417),
 * found in the venue's list by its booking id — there is no single-request
 * route, and the list is bounded (a season of rounds). Gated like the venue
 * request: the list is `permission.reservation.manage` at the API, so it is read
 * only for somebody who holds it, and anybody else reads a sentence naming it.
 */
async function TournamentHoldPanel({
  businessId,
  bookingId,
  conversationId,
  mayDecide,
  done,
}: {
  readonly businessId: string;
  readonly bookingId: string;
  readonly conversationId: string;
  readonly mayDecide: boolean;
  readonly done: TournamentHoldOutcome | undefined;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('bookings.tournaments');

  if (!mayDecide) {
    return (
      <Panel title={t('request')}>
        <p
          className="text-sm text-foreground-muted"
          data-testid="tournament-hold-permission-required"
        >
          {t('needsPermission', { permission: DECIDE })}
        </p>
      </Panel>
    );
  }

  const [holds, detail, copy] = await Promise.all([
    tournamentHolds(businessId),
    businessDetail(businessId),
    tournamentHoldActionCopy(),
  ]);
  if (!holds.ok) {
    return (
      <Panel title={t('request')}>
        <ReadNotice reason={holds.reason} />
      </Panel>
    );
  }
  const hold = holds.data.find((one) => one.bookingId === bookingId);
  if (hold === undefined) {
    return (
      <Panel title={t('request')}>
        <ReadNotice reason="not_found" />
      </Panel>
    );
  }

  return (
    <Panel title={t('request')} description={t('decideHint')}>
      <div className="space-y-6">
        {done === undefined ? null : (
          <output className="block text-sm" data-testid="tournament-hold-done">
            {t(`done.${done}`)}
          </output>
        )}
        <TournamentHoldCard hold={hold} timezone={detail.ok ? detail.data.timezone : null} />
        <TournamentHoldActions
          businessId={businessId}
          bookingId={hold.bookingId}
          status={hold.status}
          origin="thread"
          conversationId={conversationId}
          csrfField={<CsrfField />}
          copy={copy}
        />
      </div>
    </Panel>
  );
}
