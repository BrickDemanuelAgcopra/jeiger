/**
 * The same invitation, answered in-app — `/events/:eventId/invitation`
 * (`CS-5`).
 *
 * The session is the proof here, so there is no token on this screen at all:
 * not in the route, not in the body, not in a log line. That is the point of
 * the route existing beside `/i/:eventId` — a recipient who has an account
 * answers without spending the mailed link, and a push notification can deep
 * link straight here (`DeepLinkTemplateSchema` excludes `?`, which is exactly
 * why a push can never carry a token).
 *
 * Everything below the header is shared with the link screen, because it is the
 * same decision: `InvitationDetails` and `AnswerForm`, with `mode: 'app'`.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { InvitationAnswerResult, InvitationView } from '@jeiger/contracts';
import { Badge, Button, GlassSurface, useTheme } from '@jeiger/ui-native';

import { AnswerForm } from '@/components/invitations/AnswerForm';
import { InvitationDetails } from '@/components/invitations/InvitationDetails';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { myInvitation } from '@/lib/api/invitations';

export default function MyInvitationScreen() {
  const theme = useTheme();
  const { eventId } = useLocalSearchParams<{ eventId: string }>();

  const [view, setView] = useState<InvitationView | null>(null);
  const [readAt, setReadAt] = useState(() => Date.now());
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [answered, setAnswered] = useState<InvitationAnswerResult | null>(null);

  const read = useCallback(async (): Promise<void> => {
    if (eventId === undefined) return;
    setFailure(null);
    try {
      const mine = await myInvitation(eventId);
      setView(mine);
      setMissing(mine === null);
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

  if (failure !== null) {
    return (
      <Screen testID="my-invitation-screen">
        <ScreenHeader title="Your invitation" />
        <ErrorState message={failure} onRetry={() => void read()} />
      </Screen>
    );
  }

  if (missing) {
    return (
      <Screen testID="my-invitation-screen">
        <ScreenHeader title="Your invitation" />
        <EmptyState
          icon="send"
          title="No invitation here"
          message="You are not on this event’s guest list, or the organizer has not sent invitations yet."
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
      <Screen testID="my-invitation-screen">
        <ScreenHeader title="Your invitation" />
        <Loading />
      </Screen>
    );
  }

  return (
    <Screen scroll insetBottom testID="my-invitation-screen">
      <ScreenHeader
        title="Your invitation"
        subtitle={answered === null ? 'Approve, reject or propose a change' : 'Answered'}
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <InvitationDetails view={view} now={readAt} />

        {answered === null ? (
          <AnswerForm
            view={view}
            mode={{ kind: 'app' }}
            onAnswered={(result) => {
              setAnswered(result);
              // The form the answer changes is this screen's own, so it re-reads
              // rather than leaving a stale set of buttons on the table.
              void read();
            }}
            testID="invitation-answer"
          />
        ) : (
          <GlassSurface testID="invitation-answered">
            <View style={{ gap: theme.space[2] }}>
              <Badge state={answered.state} size="sm" />
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {answered.roundId === null
                  ? 'The organizer can see your answer.'
                  : 'Your counter-proposal is with the organizer.'}
              </Text>
            </View>
          </GlassSurface>
        )}

        <Button
          variant="secondary"
          fullWidth
          onPress={() => router.push(`/events/${encodeURIComponent(view.eventId)}`)}
          testID="invitation-open-event"
        >
          See the event
        </Button>
      </View>
    </Screen>
  );
}
