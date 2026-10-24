/**
 * `jeiger://r?t=…` and `https://jeiger.com/r?t=…` — a friend's recommendation
 * (`PROF-6`; P87f · TASK-087f, over P87d's API; ADR-109, ADR-110).
 *
 * §2 calls the link **app-only**, and this is the screen that makes that true:
 * the universal-link association sends `https://jeiger.com/r?t=…` here for
 * anybody who has JEIGER installed, and `RECOMMENDATION_PATH` is the same `/r`
 * the server built the link from — `DeepLinkTemplateSchema` admits it, so
 * `pathFromDeepLink` routes a push carrying one here too. The route file is at
 * `app/r.tsx` because Expo Router maps the path to the file, which is the whole
 * reason this tree mirrors `apps/web`'s.
 *
 * ## Reading never spends it; the answer does
 *
 * The screen reads on focus, which is safe precisely because `GET
 * /recommendations?t=` is idempotent — a preview fetch, a backgrounded app and
 * a double tap all leave the link working. `POST /recommendations/accept` is
 * the button, and it is the only thing that says **whose** profile this is.
 * Until then the screen has two display names and an expiry and nothing else:
 * no photograph, no bio, no account id. That is what keeps `PROF-6` inside
 * q51's rule that a profile is signed-in only.
 *
 * ## Both routes need a session, so a 401 is the session and not the link
 *
 * This is the one bearer link on the platform whose routes are authenticated —
 * an invitation names an event and a gift code names a product, while this
 * names a *person*. A signed-out phone therefore gets a sentence about signing
 * in rather than "this link does not work", and the link is still unspent when
 * they come back. `useFocusEffect` re-reads when they do.
 *
 * ## The three ends are three sentences
 *
 * Forged (404), withdrawn or expired (410) and already answered (409) are
 * different things that happened, and each is said plainly rather than through
 * a not-found screen. The words are `RECOMMENDATION_LINK_MESSAGES`, so the web
 * page and this one cannot describe one link two ways.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  RECOMMENDATION_LINK_MESSAGES,
  RECOMMENDATION_PATH,
  looksLikeRecommendationToken,
  type ProfileRecommendationView,
  type RecommendationLinkRefusal,
} from '@jeiger/contracts';
import { Button, GlassSurface, useTheme } from '@jeiger/ui-native';

import { Notice } from '@/components/dating/parts';
import { Loading, Screen, ScreenHeader } from '@/components/Screen';
import { acceptRecommendation, readRecommendation } from '@/lib/api/recommendations';
import { refusalOf } from '@/lib/api/refusal';

/** Somebody with no display name. Both people can be one, for a real pair (q678). */
const SOMEONE = 'Someone';

function linkMessage(code: string, apiMessage: string): string {
  // `CODE_BY_STATUS` maps a 401 to `unauthenticated`, and on these two routes a
  // 401 is always the session rather than the link.
  if (code === 'unauthenticated') {
    return 'Sign in to open this link. It will still be waiting — reading it does not use it up.';
  }
  return (
    RECOMMENDATION_LINK_MESSAGES[code as RecommendationLinkRefusal] ??
    (apiMessage.trim().length > 0 ? apiMessage : 'This link does not work.')
  );
}

export default function RecommendationLinkScreen() {
  const theme = useTheme();
  const { t } = useLocalSearchParams<{ t?: string }>();
  const token = typeof t === 'string' ? t : '';

  const [view, setView] = useState<ProfileRecommendationView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Whether the refusal was the session rather than the link — see the header. */
  const [signedOut, setSignedOut] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  const read = useCallback(async (): Promise<void> => {
    if (!looksLikeRecommendationToken(token)) {
      setProblem(RECOMMENDATION_LINK_MESSAGES.recommendation_not_found);
      setLoaded(true);
      return;
    }
    try {
      setView(await readRecommendation(token));
      setProblem(null);
      setSignedOut(false);
    } catch (caught) {
      const refused = refusalOf(caught, 'This link does not work.');
      setView(null);
      setSignedOut(refused.code === 'unauthenticated');
      setProblem(linkMessage(refused.code, refused.message));
    } finally {
      setLoaded(true);
    }
  }, [token]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const accept = useCallback(async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const answer = await acceptRecommendation(token);
      /*
       * `replace`, not `push`: the link is spent, so leaving this screen in the
       * back stack would send somebody who taps Back to a page that now says
       * "somebody has already opened this link" about their own answer.
       */
      router.replace(`/u/${encodeURIComponent(answer.userId)}`);
    } catch (caught) {
      const refused = refusalOf(caught, 'This link could not be opened.');
      setProblem(linkMessage(refused.code, refused.message));
      setBusy(false);
    }
  }, [token]);

  if (!loaded) {
    return (
      <Screen testID="recommendation-screen">
        <ScreenHeader title="A recommendation" />
        <Loading />
      </Screen>
    );
  }

  return (
    <Screen insetBottom testID="recommendation-screen">
      <ScreenHeader title="A recommendation" />
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}>
        {view === null ? (
          <Notice
            testID="recommendation-problem"
            action={
              signedOut ? (
                /*
                 * The one refusal with something to do about it. `next` carries
                 * the whole `/r?t=…`, which `returnPath` re-validates through
                 * the same allow-list every deep link passes — and unlike the
                 * web's `/login?next=` (q683) that path never reaches a URL bar,
                 * a history entry or the `Referer` of anything, because the
                 * navigation is in-process. Reading never spends the link, so
                 * the round trip costs nothing.
                 */
                <Button
                  size="sm"
                  variant="uv"
                  onPress={() =>
                    router.push(
                      `/(auth)/login?next=${encodeURIComponent(`${RECOMMENDATION_PATH}?t=${token}`)}`,
                    )
                  }
                  testID="recommendation-sign-in"
                >
                  Sign in
                </Button>
              ) : undefined
            }
          >
            {problem ?? 'This link does not work.'}
          </Notice>
        ) : (
          <>
            <GlassSurface>
              <View style={{ gap: theme.space[2] }}>
                <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>
                  {`${view.recommendedBy ?? SOMEONE} thinks you should meet ${
                    view.subjectDisplayName ?? SOMEONE
                  }`}
                </Text>
                <Text style={caption} testID="recommendation-expiry">
                  {`This link works once, until ${new Date(view.expiresAt).toLocaleString()}.`}
                </Text>
                <Text style={caption}>
                  Opening it is what shows you whose profile it is. Until then, nothing here says
                  who they are.
                </Text>
              </View>
            </GlassSurface>

            {problem === null ? null : <Notice testID="recommendation-problem">{problem}</Notice>}

            <Button
              variant="uv"
              loading={busy}
              onPress={() => void accept()}
              testID="recommendation-accept"
            >
              {view.acceptedByYou ? 'See their profile' : 'See who it is'}
            </Button>
          </>
        )}
      </ScrollView>
    </Screen>
  );
}
