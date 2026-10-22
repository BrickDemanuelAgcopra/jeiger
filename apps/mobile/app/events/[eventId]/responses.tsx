/**
 * The organizer's response console — `/events/:eventId/responses` (`CS-6`).
 *
 * Who has answered, what they proposed, and the two decisions the organizer may
 * make about a pending round: approve it, or reject it and let them try again
 * while rounds remain (`event.counter_proposal_max_rounds`).
 *
 * ## The console decides nothing on its own
 *
 * `maxRounds` and `roundsUsed` come from the server, `state` is PDD §8.1's, and
 * `canResend` (contracts, shared with `apps/web`) only decides whether to
 * *draw* the Re-send button — the route refuses anything else. Nothing here
 * computes a share or infers that a round has lapsed: an expired round is a
 * status the server writes when its job runs, and a console that greyed one out
 * early would disagree with the lock.
 *
 * ## Every decision carries an idempotency key minted when it is made
 *
 * Approving a round moves the event and can re-invite other participants whose
 * share the approval changed. A double tap on a slow connection must do that
 * once, so the key belongs to the decision (`useIdempotencyKey`), not to the
 * request.
 *
 * ## The new link never comes back here
 *
 * `resendInvitation` answers with the window, not the token. The route mints a
 * fresh single-use credential and mails it; an organizer's screen holding a
 * copy would be a copy of somebody else's credential.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  canResend,
  EVENT_PARTICIPANT_STATUS_LABELS,
  formatEventWhen,
  PROPOSAL_ROUND_STATUS_LABELS,
  type EventResponsesView,
  type ParticipantResponse,
  type ProposalRoundView,
} from '@jeiger/contracts';
import { Badge, Button, Card, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { useIdempotencyKey } from '@/lib/api/idempotency';
import { decideProposal, eventResponses, resendInvitation } from '@/lib/api/invitations';

export default function ResponsesScreen() {
  const theme = useTheme();
  const { eventId } = useLocalSearchParams<{ eventId: string }>();

  const [view, setView] = useState<EventResponsesView | null>(null);
  const [missing, setMissing] = useState(false);
  const [readAt, setReadAt] = useState(() => Date.now());
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const keyFor = useIdempotencyKey();

  const read = useCallback(async (): Promise<void> => {
    if (eventId === undefined) return;
    setFailure(null);
    try {
      const next = await eventResponses(eventId);
      setView(next);
      setMissing(next === null);
      setReadAt(Date.now());
    } catch (caught) {
      setFailure(describeError(caught));
    }
  }, [eventId]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const decide = useCallback(
    async (roundId: string, decision: 'approve' | 'reject'): Promise<void> => {
      if (view === null || eventId === undefined) return;
      setBusy(roundId);
      setFailure(null);
      try {
        await decideProposal(
          eventId,
          roundId,
          decision,
          view.eventType,
          keyFor(`${decision}:${roundId}`),
        );
        await read();
      } catch (caught) {
        setFailure(describeError(caught));
      } finally {
        setBusy(null);
      }
    },
    [eventId, keyFor, read, view],
  );

  const resend = useCallback(
    async (participantId: string): Promise<void> => {
      if (view === null || eventId === undefined) return;
      setBusy(participantId);
      setFailure(null);
      try {
        await resendInvitation(
          eventId,
          participantId,
          view.eventType,
          keyFor(`resend:${participantId}`),
        );
        await read();
      } catch (caught) {
        setFailure(describeError(caught));
      } finally {
        setBusy(null);
      }
    },
    [eventId, keyFor, read, view],
  );

  if (missing) {
    return (
      <Screen testID="responses-screen">
        <ScreenHeader title="Responses" />
        <EmptyState
          icon="users"
          title="Not yours to see"
          message="Only the people who run this event can see who has answered."
          action={
            <Button
              variant="secondary"
              size="sm"
              onPress={() => router.replace(`/events/${encodeURIComponent(eventId ?? '')}`)}
            >
              See the event
            </Button>
          }
        />
      </Screen>
    );
  }

  if (view === null) {
    return (
      <Screen testID="responses-screen">
        <ScreenHeader title="Responses" />
        {failure === null ? (
          <Loading />
        ) : (
          <ErrorState message={failure} onRetry={() => void read()} />
        )}
      </Screen>
    );
  }

  return (
    <Screen scroll insetBottom testID="responses-screen">
      <ScreenHeader
        title="Responses"
        subtitle={`${String(view.counts.Accepted)} accepted · ${String(view.counts.CounterProposed)} proposing · ${String(view.counts.Invited)} waiting`}
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
          <Badge state={view.state} size="sm" testID="event-state" />
          {view.maxRounds === null ? null : (
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
              {`Up to ${String(view.maxRounds)} rounds each`}
            </Text>
          )}
        </View>

        {failure === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            testID="responses-error"
            style={{ ...theme.type.bodySm, color: theme.colors.danger }}
          >
            {failure}
          </Text>
        )}

        {view.participants.length === 0 ? (
          <EmptyState
            icon="send"
            title="Nobody invited yet"
            message="Add people on the event form and send the invitations."
          />
        ) : (
          view.participants.map((participant) => (
            <ParticipantCard
              key={participant.participantId}
              participant={participant}
              view={view}
              now={readAt}
              busy={busy}
              onDecide={(roundId, decision) => void decide(roundId, decision)}
              onResend={(participantId) => void resend(participantId)}
            />
          ))
        )}
      </View>
    </Screen>
  );
}

function ParticipantCard({
  participant,
  view,
  now,
  busy,
  onDecide,
  onResend,
}: {
  participant: ParticipantResponse;
  view: EventResponsesView;
  now: number;
  busy: string | null;
  onDecide: (roundId: string, decision: 'approve' | 'reject') => void;
  onResend: (participantId: string) => void;
}) {
  const theme = useTheme();
  const showResend = canResend(participant.status, view.state, view.inviteExpiresAt, now);

  return (
    <Card variant="glass" testID={`participant-${participant.participantId}`}>
      <View style={{ gap: theme.space[3] }}>
        <View
          style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.space[2] }}
        >
          <Text style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}>
            {participant.name}
          </Text>
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            {EVENT_PARTICIPANT_STATUS_LABELS[participant.status]}
          </Text>
        </View>

        {participant.sharePct === null ? null : (
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            {`Share: ${String(participant.sharePct)}%`}
          </Text>
        )}

        {participant.rounds.map((round) => (
          <Round
            key={round.id}
            round={round}
            view={view}
            pending={round.id === participant.pendingRoundId}
            busy={busy === round.id}
            onDecide={onDecide}
          />
        ))}

        {/* A link is outstanding: nothing to decide, and re-sending replaces it. */}
        {participant.linkOpen && showResend ? (
          <Button
            variant="secondary"
            size="sm"
            onPress={() => onResend(participant.participantId)}
            loading={busy === participant.participantId}
            disabled={busy !== null}
            testID={`resend-${participant.participantId}`}
          >
            Re-send the link
          </Button>
        ) : null}
      </View>
    </Card>
  );
}

function Round({
  round,
  view,
  pending,
  busy,
  onDecide,
}: {
  round: ProposalRoundView;
  view: EventResponsesView;
  pending: boolean;
  busy: boolean;
  onDecide: (roundId: string, decision: 'approve' | 'reject') => void;
}) {
  const theme = useTheme();

  const proposed = [
    round.proposedPct === null ? null : `${String(round.proposedPct)}%`,
    round.proposedStartsAt === null
      ? null
      : formatEventWhen(
          { startsAt: round.proposedStartsAt, durationMin: null, timezone: null },
          'en-GB',
        ),
    round.proposedVenue?.name ?? null,
  ].filter((part): part is string => part !== null);

  return (
    <View
      style={{
        gap: theme.space[2],
        padding: theme.space[3],
        borderRadius: theme.radius.md,
        backgroundColor: theme.colors.surfaceSunken,
      }}
      testID={`round-${round.id}`}
    >
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
        {`Round ${String(round.roundNo)} · ${PROPOSAL_ROUND_STATUS_LABELS[round.status]}`}
      </Text>
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
        {proposed.length === 0 ? 'No change proposed' : proposed.join(' · ')}
      </Text>

      {pending && round.status === 'pending' ? (
        <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
          <Button
            size="sm"
            onPress={() => onDecide(round.id, 'approve')}
            loading={busy}
            disabled={busy}
            testID={`approve-${round.id}`}
            style={{ flex: 1 }}
          >
            Approve
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onPress={() => onDecide(round.id, 'reject')}
            disabled={busy}
            testID={`reject-${round.id}`}
            style={{ flex: 1 }}
          >
            Reject
          </Button>
        </View>
      ) : null}

      {/* The event's own state decides whether the round is still live; an
          expired one says so because the server wrote that status, not because
          this screen compared a clock. */}
      {round.status === 'pending' && view.state !== 'Sent' && view.state !== 'PartiallyAccepted' ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          This event is no longer taking decisions.
        </Text>
      ) : null}
    </View>
  );
}
