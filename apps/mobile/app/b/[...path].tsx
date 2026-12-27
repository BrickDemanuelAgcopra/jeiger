/**
 * A business alert on the phone — `/b/:businessId/…` (TASK-309 · `BIZ-14`).
 *
 * The dashboard is on the web, so this opens the page there: the site forwards
 * the path to the dashboard's origin. The screen behind it offers the same link
 * again, for somebody who comes back from the browser. TASK-310 onwards adds
 * native screens beside this file, and Expo Router prefers the exact route.
 */

import { useEffect } from 'react';
import { Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { isDashboardPath } from '@jeiger/contracts';
import { Button, GlassSurface, useTheme } from '@jeiger/ui-native';

import { Screen, ScreenHeader } from '@/components/Screen';
import { dashboardUrl, openOnSite } from '@/lib/for-business';

export default function DashboardLinkScreen() {
  const theme = useTheme();
  const { path } = useLocalSearchParams<{ path: string[] }>();
  const full = `/b/${(path ?? []).join('/')}`;
  const url = isDashboardPath(full) ? dashboardUrl(full) : null;

  useEffect(() => {
    if (url === null) router.replace('/');
    else void openOnSite(url);
  }, [url]);

  if (url === null) return null;

  return (
    <Screen testID="dashboard-link-screen">
      <ScreenHeader title="JEIGER for Business" />
      <GlassSurface padding={theme.space[4]}>
        <View style={{ gap: theme.space[3] }}>
          <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
            This opens in the business dashboard, in your browser.
          </Text>
          <Button onPress={() => void openOnSite(url)} testID="dashboard-link-open">
            Open the dashboard
          </Button>
        </View>
      </GlassSurface>
    </Screen>
  );
}
