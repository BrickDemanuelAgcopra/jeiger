/**
 * The queue, from the point of view of somebody standing in it (`RSVP-2`; P86c
 * · TASK-086c; feature map §14 row 2, Consumer column).
 *
 * The same four states the web draws, decided by the same pure function:
 * `eventWaitlistAttendeeActions` reads the transition table the service asks
 * under its row lock, so neither surface keeps a list of statuses that could
 * drift from it (the P81b rule), and neither can offer Claim on an offer whose
 * window has closed — the row honestly says `offered` until the job settles
 * it, so the instant is what is asked (`eventWaitlistOfferIsLive`).
 *
 * **Claiming is answering Yes.** There is no claim route: `ResponseService`
 * claims the offer inside the same transaction as the RSVP (ADR-103 §4), so
 * the button calls `setRsvp` with the party the entry already carries — and it
 * cannot be refused for capacity, because the place is held.
 *
 * The clock is this device's, which is the one difference from the web (where
 * the server's instant is rendered so hydration matches). A phone with a badly
 * wrong clock could draw Claim a little late or a little early; the API
 * refuses either way, and its sentence is what the panel then shows.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { Button, useTheme } from '@jeiger/ui-native';
import {
  eventWaitlistAttendeeActions,
  type EventWaitlistEntryView,
  type RsvpAnswer,
} from '@jeiger/contracts';

import { joinWaitlist, leaveWaitlist } from '@/lib/api/attendance';
import { describeError } from '@/lib/api/describe';
import * as events from '@/lib/api/events';
import { answerProblemOf, ANSWER_PROBLEM_COPY, type AnswerProblem } from '@/lib/registration-copy';

const NO_ANSWERS: readonly RsvpAnswer[] = [];

export function WaitlistPanel({
  eventId,
  entry,
  waitingCount,
  answers = NO_ANSWERS,
  onAnswerRefused,
  onChanged,
}: {
  readonly eventId: string;
  /** This viewer's own entry, or `null` when they are not in the queue. */
  readonly entry: EventWaitlistEntryView | null;
  readonly waitingCount: number;
  /** P100j: a claim is an RSVP, so it sends the registration answers too. */
  readonly answers?: readonly RsvpAnswer[];
  /** P100j: a refusal naming a question, for the screen to show beside it. */
  readonly onAnswerRefused?: (problem: AnswerProblem) => void;
  readonly onChanged: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  const run = useCallback(
    async (act: () => Promise<unknown>): Promise<void> => {
      setBusy(true);
      setError(null);
      try {
        await act();
        onChanged();
      } catch (caught) {
        const named = answerProblemOf(caught);
        if (named !== null && onAnswerRefused !== undefined) {
          onAnswerRefused(named);
          setError(ANSWER_PROBLEM_COPY[named.code]);
        } else {
          setError(describeError(caught));
        }
      } finally {
        setBusy(false);
      }
    },
    [onChanged, onAnswerRefused],
  );

  const actions = entry === null ? null : eventWaitlistAttendeeActions(entry, new Date());

  return (
    <View style={{ gap: theme.space[2] }} testID="waitlist-panel">
      {actions === null || entry === null || !(actions.canLeave || actions.canClaim) ? (
        <>
          <Text style={caption} testID="waitlist-count">
            {waitingCount === 0
              ? 'Nobody is waiting.'
              : `${String(waitingCount)} ${waitingCount === 1 ? 'person is' : 'people are'} waiting.`}
          </Text>
          <Button
            size="sm"
            variant="secondary"
            loading={busy}
            onPress={() => void run(async () => joinWaitlist(eventId))}
            testID="waitlist-join"
          >
            Join the waitlist
          </Button>
        </>
      ) : (
        <>
          {actions.canClaim ? (
            <>
              <Text
                style={{ ...theme.type.body, color: theme.colors.foreground }}
                testID="waitlist-offered"
              >
                A place has come free and it is yours.
              </Text>
              {entry.claimExpiresAt === null ? null : (
                <Text style={caption}>
                  {`Claim it by ${new Date(entry.claimExpiresAt).toLocaleString()}.`}
                </Text>
              )}
              <Button
                size="sm"
                loading={busy}
                onPress={() =>
                  void run(async () => events.setRsvp(eventId, 'going', entry.guests, answers))
                }
                testID="waitlist-claim"
              >
                Claim your place
              </Button>
            </>
          ) : actions.offerLapsed ? (
            <Text style={caption} testID="waitlist-lapsed">
              Your claim window has closed. You are no longer holding that place.
            </Text>
          ) : (
            <Text style={caption} testID="waitlist-position">
              {entry.position === null
                ? 'You are on the waitlist.'
                : `You are number ${String(entry.position)} in the queue.`}
            </Text>
          )}
          {actions.canLeave ? (
            <Button
              size="sm"
              variant="ghost"
              loading={busy}
              onPress={() => void run(async () => leaveWaitlist(eventId))}
              testID="waitlist-leave"
            >
              Leave the waitlist
            </Button>
          ) : null}
        </>
      )}

      {error === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.colors.danger }}
          testID="waitlist-error"
        >
          {error}
        </Text>
      )}
    </View>
  );
}
