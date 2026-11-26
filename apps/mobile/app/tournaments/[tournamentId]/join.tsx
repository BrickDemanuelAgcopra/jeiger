/**
 * `/tournaments/:tournamentId/join?t=…` on the phone — an emailed doubles
 * partner invitation (TASK-244i · `TRN-4`, PRD §12 q1366), opened by the
 * verified app link or `jeiger://tournaments/:id/join?t=…`.
 *
 * **Claimed here, not handed to the browser.** TASK-174's Meetup link goes back
 * to the browser because its token *is* a guest's pass, kept by the page for
 * somebody with no account. This token is different: the API binds it to the
 * signed-in account that presents it (`POST …/invitations/claim`), and the
 * phone holds a session. So a signed-in person accepts natively; a signed-out
 * one is sent to sign in with this link as the `next` path, and lands back
 * here. The claim is a **button**, never on open, because it spends a
 * single-use token and a person may have opened somebody else's forwarded
 * link. The idempotency key is the decision's (the token), so a retry after a
 * lost answer replays rather than meeting "already used".
 *
 * The token is checked only for its shape before it goes anywhere, and is
 * never stored.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { IdSchema, tournamentJoinPath, tournamentPath } from '@jeiger/contracts';
import { Button, GlassSurface, useTheme } from '@jeiger/ui-native';

import { Loading, Screen, ScreenHeader } from '@/components/Screen';
import { useIdempotencyKey } from '@/lib/api/idempotency';
import { refusalOf } from '@/lib/api/refusal';
import { claimPartnerInvitation } from '@/lib/api/tournaments';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { myUserId } from '@/lib/session/me';
import { tournamentCopy, tournamentProblemOf } from '@/lib/tournament-copy';
import { TOURNAMENT_INVITE_TOKEN } from '@/lib/tournament-links';

export default function TournamentJoinScreen(): React.JSX.Element {
  const theme = useTheme();
  const copy = tournamentCopy();
  const keyFor = useIdempotencyKey();
  const { tournamentId, t } = useLocalSearchParams<{ tournamentId: string; t?: string }>();
  const token = typeof t === 'string' && TOURNAMENT_INVITE_TOKEN.test(t) ? t : null;
  const valid = IdSchema.safeParse(tournamentId).success && token !== null;
  const load = useCallback(async () => ({ viewerUserId: await myUserId() }), []);
  const read = useDatingRead(load);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  const claim = async (): Promise<void> => {
    if (token === null) return;
    setBusy(true);
    setProblem(null);
    try {
      await claimPartnerInvitation(tournamentId, token, keyFor(`claim:${token}`));
      setDone(true);
    } catch (caught) {
      setProblem(tournamentProblemOf(refusalOf(caught, copy.unknownProblem), copy));
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode;
  if (!valid) {
    body = (
      <Text style={caption} testID="join-bad-link">
        {copy.joinBadLink}
      </Text>
    );
  } else if (read.value === undefined) {
    body = <Loading />;
  } else if (read.value.viewerUserId === null) {
    body = (
      <View style={{ gap: theme.space[2] }}>
        <Text style={caption} testID="join-sign-in-note">
          {copy.joinSignIn}
        </Text>
        <Button
          onPress={() =>
            router.push({
              pathname: '/(auth)/login',
              params: { next: tournamentJoinPath(tournamentId, token ?? undefined) },
            })
          }
          testID="join-sign-in"
        >
          {copy.joinSignInButton}
        </Button>
      </View>
    );
  } else if (done) {
    body = (
      <View style={{ gap: theme.space[2] }}>
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.body, color: theme.colors.foreground }}
          testID="join-accepted"
        >
          {copy.joinAccepted}
        </Text>
        <Button
          onPress={() => router.replace(tournamentPath(tournamentId) as Href)}
          testID="join-open"
        >
          {copy.joinOpenTournament}
        </Button>
      </View>
    );
  } else {
    body = (
      <View style={{ gap: theme.space[2] }}>
        <Text style={caption}>{copy.joinIntro}</Text>
        {problem === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.danger }}
            testID="join-problem"
          >
            {problem}
          </Text>
        )}
        <Button loading={busy} onPress={() => void claim()} testID="join-accept">
          {copy.joinAccept}
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onPress={() => router.replace(tournamentPath(tournamentId) as Href)}
          testID="join-view"
        >
          {copy.joinOpenTournament}
        </Button>
      </View>
    );
  }

  return (
    <Screen testID="tournament-join-screen">
      <ScreenHeader title={copy.joinTitle} />
      <View style={{ padding: theme.space[4] }}>
        <GlassSurface>{body}</GlassSurface>
      </View>
    </Screen>
  );
}
