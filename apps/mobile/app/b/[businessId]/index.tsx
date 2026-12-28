/**
 * One business — `/b/:businessId` (TASK-310 · `BIZ-14`): the daily sections this
 * account's permissions allow here, and the way to the full dashboard.
 */

import { ScrollView } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { dashboardPath } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { BusinessFrame } from '@/components/business/BusinessFrame';
import { LinkRow } from '@/components/business/LinkRow';
import { Screen, ScreenHeader } from '@/components/Screen';
import { placeOf, sectionsFor } from '@/lib/business/sections';
import { dashboardUrl, openOnSite } from '@/lib/for-business';

export default function BusinessHomeScreen() {
  const theme = useTheme();
  const { businessId } = useLocalSearchParams<{ businessId: string }>();
  const home = dashboardPath(businessId);

  return (
    <BusinessFrame businessId={businessId} path={home} title="Your business">
      {(business, count) => {
        const place = placeOf(business);
        return (
          <Screen insetBottom testID="business-home">
            <ScreenHeader
              title={business.name}
              {...(place === '' ? {} : { subtitle: place })}
              right={
                count > 1 ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    accessibilityLabel="Switch business"
                    // `navigate` goes back to the list when it is behind this screen.
                    onPress={() => router.navigate('/b' as never)}
                    testID="business-switch"
                  >
                    Switch
                  </Button>
                ) : undefined
              }
            />
            <ScrollView contentContainerStyle={{ padding: theme.space[3], gap: theme.space[2] }}>
              {sectionsFor(business).map((section) => {
                const path = dashboardPath(businessId, section.segment);
                return (
                  <LinkRow
                    key={section.segment}
                    icon={section.icon}
                    label={section.label}
                    external={!section.native}
                    onPress={() =>
                      section.native
                        ? router.push(path as never)
                        : void openOnSite(dashboardUrl(path))
                    }
                    testID={`section-${section.segment}`}
                  />
                );
              })}
              <LinkRow
                icon="building-2"
                label="Full dashboard"
                detail="Setup, team, ads, billing and reports"
                external
                onPress={() => void openOnSite(dashboardUrl(home))}
                testID="section-dashboard"
              />
            </ScrollView>
          </Screen>
        );
      }}
    </BusinessFrame>
  );
}
