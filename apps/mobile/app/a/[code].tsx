/**
 * `https://jeiger.com/a/:code` — an affiliate link, opened in the app
 * (TASK-106s · `MON-4`; feature map §39 "tracking codes, cookie windows";
 * ADR-164 §3, PRD §12 q1139).
 *
 * The web's `/a/:code` route is a redirect; this is its screen. The OS hands
 * the shared `https` address here through the universal-link association
 * (`/a/*` in the web's `apple-app-site-association`; Android's intent filter
 * claims every path), and Expo Router maps the path to this file.
 *
 * `followAffiliateLink` records the click with no session, keeps its id in the
 * secure store until its window closes, claims it at once when signed in, and
 * answers where to land: the product or the venue (`affiliateTargetPath`,
 * which this app routes as the web does). The screen **replaces** itself with
 * that screen, so Back does not follow the link a second time.
 *
 * Following is a write, so it happens **once per attempt** — armed in a ref,
 * not on focus — and a React development double-mount records nothing twice.
 * A link that cannot be followed is one sentence (q1112); one that failed
 * offers to try again.
 */

import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { Button, useTheme } from '@jeiger/ui-native';

import { Loading, Screen, ScreenHeader } from '@/components/Screen';
import { AFFILIATE_LINK_COPY } from '@/lib/affiliate-copy';
import { followAffiliateLink } from '@/lib/affiliate-clicks';
import { accessToken } from '@/lib/session/session-store';

export default function AffiliateLinkScreen() {
  const theme = useTheme();
  const { code } = useLocalSearchParams<{ code?: string }>();
  const [ended, setEnded] = useState<'unavailable' | 'failed' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const followed = useRef<number | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (followed.current === attempt) return;
    followed.current = attempt;
    void (async () => {
      const result = await followAffiliateLink(code, accessToken);
      if (!mounted.current) return;
      if (result.kind === 'ok') router.replace(result.path as Href);
      else setEnded(result.kind);
    })();
  }, [attempt, code]);

  if (ended === null) {
    return (
      <Screen testID="affiliate-link-screen">
        <Loading testID="affiliate-link-following" />
      </Screen>
    );
  }

  return (
    <Screen testID="affiliate-link-screen">
      <ScreenHeader title={AFFILIATE_LINK_COPY.heading} />
      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <Text
          testID={`affiliate-link-${ended}`}
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.body, color: theme.colors.foregroundMuted }}
        >
          {AFFILIATE_LINK_COPY.ends[ended]}
        </Text>
        {ended === 'failed' ? (
          <Button
            testID="affiliate-link-retry"
            onPress={() => {
              setEnded(null);
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </Button>
        ) : null}
        <Button
          variant="secondary"
          testID="affiliate-link-browse"
          onPress={() => router.replace('/(tabs)/search')}
        >
          {AFFILIATE_LINK_COPY.browse}
        </Button>
      </View>
    </Screen>
  );
}
