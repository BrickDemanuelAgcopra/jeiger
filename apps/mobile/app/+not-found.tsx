/**
 * A link this build of the app does not have a screen for.
 *
 * Reached more often than a 404 on the web, and for a reason worth naming: a
 * phone on the store is **older than the server**. A notification whose deep
 * link points at a route added last week arrives on a build from last month,
 * and `pathFromDeepLink` happily validates the path — it is a legitimate JEIGER
 * path, just not one this binary knows.
 *
 * So the copy says "update", not "not found": the destination exists, and the
 * user's own app is what cannot show it. The escape hatch is the web, which is
 * always current.
 */

import { Linking, View } from 'react-native';
import { router, usePathname } from 'expo-router';
import { Button, useTheme } from '@jeiger/ui-native';

import { EmptyState, Screen, ScreenHeader } from '@/components/Screen';
import { siteBaseUrl } from '@/lib/env';

export default function NotFoundScreen() {
  const theme = useTheme();
  const path = usePathname();

  return (
    <Screen testID="not-found-screen">
      <ScreenHeader title="Not in this version" />

      <View style={{ paddingHorizontal: theme.space[4] }}>
        <EmptyState
          icon="wifi-off"
          title="This link needs a newer app"
          message="Update JEIGER, or open it on the web — that always has everything."
          action={
            <View style={{ gap: theme.space[2] }}>
              <Button
                onPress={() => void Linking.openURL(`${siteBaseUrl()}${path}`)}
                testID="open-on-web"
              >
                Open on the web
              </Button>
              <Button variant="secondary" onPress={() => router.replace('/(tabs)')}>
                Back to JEIGER
              </Button>
            </View>
          }
          testID="not-found"
        />
      </View>
    </Screen>
  );
}
