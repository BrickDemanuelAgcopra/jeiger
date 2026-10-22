/**
 * An invitation link — `jeiger://i/:eventId?t=` and
 * `https://jeiger.com/i/:eventId?t=` (`CS-4`, `CS-5`; PDD §12).
 *
 * P34 left a placeholder here that named the invitation and opened a browser,
 * with a header saying P56 would replace the body and keep the route. This is
 * that replacement.
 *
 * ## The link is the identity, and that decides almost everything on this screen
 *
 * The token in the URL is a single-use 256-bit credential issued to **one
 * participant**. Three consequences, each of which `apps/web`'s `/i/:eventId`
 * page reached first (ADR-054, CLAUDE.md "Pages opened by a mailed single-use
 * link"):
 *
 * - **The read sends no session.** A phone almost certainly has one, and it is
 *   not evidence about who was mailed this link — a forwarded message opens on
 *   somebody else's device. `linkInvitation` bypasses the authenticated client
 *   deliberately.
 * - **A signed-in recipient is sent to the in-app form first**, leaving the
 *   link unspent. If the session *is* the participant the invitation names,
 *   `/events/:eventId/invitation` asks the same question with the session as
 *   the proof, and the mailed link stays usable — which matters when the answer
 *   fails and they try again later from the email.
 * - **Reading never spends; the answer does.** So opening the link, closing the
 *   app and opening it again is free.
 *
 * ## Each refusal is a sentence, not a dead end
 *
 * Forged (404), spent (409) and expired (410) are three different things that
 * happened, and a recipient who already replied must not be told the invitation
 * never existed. The success state renders inline and **carries no token
 * onward**: there is nothing to navigate to that would need one.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { InvitationAnswerResult } from '@jeiger/contracts';
import { Badge, Button, GlassSurface, useTheme } from '@jeiger/ui-native';

import { AnswerForm } from '@/components/invitations/AnswerForm';
import { InvitationDetails } from '@/components/invitations/InvitationDetails';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { linkInvitation, myInvitation, type LinkInvitation } from '@/lib/api/invitations';
import { useSession } from '@/lib/session/use-session';

export default function InvitationLinkScreen() {
  const theme = useTheme();
  const { eventId, t } = useLocalSearchParams<{ eventId?: string; t?: string }>();
  const session = useSession();

  const [state, setState] = useState<LinkInvitation | null>(null);
  const [readAt, setReadAt] = useState(() => Date.now());
  const [failure, setFailure] = useState<string | null>(null);
  const [answered, setAnswered] = useState<InvitationAnswerResult | null>(null);

  const read = useCallback(async (): Promise<void> => {
    if (eventId === undefined) return;
    try {
      const resolved = await linkInvitation(eventId, t);
      setState(resolved);
      setReadAt(Date.now());
      // Cleared on success rather than before the call: a `setFailure(null)`
      // ahead of the first `await` runs synchronously inside the effect, which
      // is a second render on every mount for no change anybody sees.
      setFailure(null);
    } catch (caught) {
      setFailure(describeError(caught));
    }
  }, [eventId, t]);

  // `useFocusEffect` rather than `useEffect`, as every other screen here does:
  // a link opened, backgrounded and returned to should re-read, because the
  // organizer may have withdrawn the event in the meantime.
  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  /*
   * A signed-in recipient is sent to the in-app form, and the link is left
   * unspent.
   *
   * "Is this session the recipient?" is asked of the API, not inferred here:
   * `InvitationView` deliberately carries no user id — it is served to somebody
   * who may have no account at all — so the only honest test is whether
   * `GET /events/:id/invitation`, which answers *for the session*, names the
   * same participant row. Anybody else signed in on this device gets no
   * redirect and answers through the token, which is what the server will judge
   * them by anyway.
   */
  useEffect(() => {
    if (state?.kind !== 'ok' || answered !== null) return;
    if (session.status !== 'signed-in') return;

    let cancelled = false;
    void (async () => {
      const mine = await myInvitation(state.view.eventId).catch(() => null);
      if (cancelled || mine === null) return;
      if (mine.participantId !== state.view.participantId) return;
      router.replace(`/events/${encodeURIComponent(state.view.eventId)}/invitation`);
    })();

    return () => {
      cancelled = true;
    };
  }, [answered, session.status, state]);

  if (failure !== null) {
    return (
      <Screen testID="invitation-screen">
        <ScreenHeader title="You are invited" />
        <ErrorState message={failure} onRetry={() => void read()} />
      </Screen>
    );
  }

  if (state === null) {
    return (
      <Screen testID="invitation-screen">
        <ScreenHeader title="You are invited" />
        <Loading />
      </Screen>
    );
  }

  if (state.kind !== 'ok') {
    return (
      <Screen scroll insetBottom testID="invitation-screen">
        <ScreenHeader title="This invitation" />
        <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
          <GlassSurface testID={`invitation-${state.kind}`}>
            <View style={{ gap: theme.space[2] }}>
              <Badge tone={state.kind === 'used' ? 'neutral' : 'warning'} size="sm">
                {state.kind === 'used' ? 'Already answered' : 'No longer open'}
              </Badge>
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {refusalText(state)}
              </Text>
            </View>
          </GlassSurface>
          <Button variant="secondary" fullWidth onPress={() => router.replace('/(tabs)')}>
            Go to JEIGER
          </Button>
        </View>
      </Screen>
    );
  }

  if (answered !== null) {
    return (
      <Screen scroll insetBottom testID="invitation-screen">
        <ScreenHeader title="Thank you" subtitle="Your answer has been recorded" />
        <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
          <GlassSurface testID="invitation-answered">
            <View style={{ gap: theme.space[2] }}>
              <Badge state={answered.state} size="sm" />
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {answered.roundId === null
                  ? 'The organizer can see your answer.'
                  : 'Your counter-proposal is with the organizer. They will approve it or reply with another round.'}
              </Text>
            </View>
          </GlassSurface>
          <Button variant="secondary" fullWidth onPress={() => router.replace('/(tabs)')}>
            Go to JEIGER
          </Button>
        </View>
      </Screen>
    );
  }

  return (
    <Screen scroll insetBottom testID="invitation-screen">
      <ScreenHeader title="You are invited" subtitle="Answer below" />
      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <InvitationDetails view={state.view} now={readAt} />
        <AnswerForm
          view={state.view}
          mode={{ kind: 'link', token: t ?? '' }}
          onAnswered={setAnswered}
          testID="invitation-answer"
        />
      </View>
    </Screen>
  );
}

function refusalText(state: Exclude<LinkInvitation, { kind: 'ok' }>): string {
  switch (state.kind) {
    case 'used':
      return 'This link has already been used. An invitation can be answered once — if you need to change your answer, ask the organizer to send a new link.';
    case 'expired':
      return 'This invitation has expired. Ask the organizer to send you a new link.';
    default:
      return 'This link is not one we recognise. Check that you opened the whole link from the message you were sent.';
  }
}
