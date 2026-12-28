/**
 * A dashboard path the phone has no screen for (TASK-309, TASK-310 · `BIZ-14`).
 *
 * Opens it in the browser: the site forwards `/b/…` to the dashboard's origin.
 * What is drawn behind offers the same link again, for somebody who comes back.
 */

import { useEffect } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { isDashboardPath } from '@jeiger/contracts';
import { Button, GlassSurface, useTheme } from '@jeiger/ui-native';

import { Screen, ScreenHeader } from '@/components/Screen';
import { dashboardUrl, openOnSite } from '@/lib/for-business';

export function DashboardLink({ path }: { readonly path: string }) {
  const theme = useTheme();
  const url = isDashboardPath(path) ? dashboardUrl(path) : null;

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
