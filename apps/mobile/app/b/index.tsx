/**
 * My businesses — `/b` (TASK-310 · `BIZ-14`): every listing this account works
 * at, and how one is switched for another. Reached from the You tab.
 */

import { ScrollView } from 'react-native';
import { router } from 'expo-router';
import { dashboardPath } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { BusinessNotice } from '@/components/business/BusinessFrame';
import { LinkRow } from '@/components/business/LinkRow';
import { EmptyState, Screen, ScreenHeader } from '@/components/Screen';
import { placeOf } from '@/lib/business/sections';
import { useMyBusinesses } from '@/lib/business/use-business';
import { forBusinessUrl, openOnSite } from '@/lib/for-business';

const TITLE = 'My businesses';

export default function MyBusinessesScreen() {
  const theme = useTheme();
  const { state, retry } = useMyBusinesses();

  if (state.kind !== 'ready' && state.kind !== 'web') {
    return <BusinessNotice state={state} title={TITLE} path="/b" retry={retry} />;
  }
  const items = state.kind === 'ready' ? state.items : [];

  return (
    <Screen insetBottom testID="my-businesses-screen">
      <ScreenHeader title={TITLE} />
      {items.length === 0 ? (
        <EmptyState
          icon="building-2"
          title={state.kind === 'web' ? 'Business work is on the web' : 'No business yet'}
          message="JEIGER for Business opens in your browser."
          action={
            <Button onPress={() => void openOnSite(forBusinessUrl())} testID="businesses-web">
              Open JEIGER for Business
            </Button>
          }
        />
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: theme.space[3], gap: theme.space[2] }}
          testID="my-businesses-list"
        >
          {items.map((business) => (
            <LinkRow
              key={business.id}
              icon="building-2"
              label={business.name}
              detail={placeOf(business)}
              onPress={() => router.push(dashboardPath(business.id) as never)}
              testID={`business-${business.id}`}
            />
          ))}
        </ScrollView>
      )}
    </Screen>
  );
}
