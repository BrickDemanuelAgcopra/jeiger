/**
 * `jeiger://projects` — my quote requests (TASK-094f · `SVC-1`, feature map
 * §21 row 3 "status"; the web's `/projects`).
 *
 * Each row is worded (`PROJECT_STATUS_LABEL`), never a raw enum (q459), and
 * opens the screen the seeded copy links to (`serviceProjectPath`). A refused
 * read — the `services` flag off here — is the API's sentence, not an empty
 * list that would tell somebody their requests are gone.
 */

import { useCallback } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { serviceProjectPath } from '@jeiger/contracts';
import { Badge, Button, Card, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { isRefused } from '@/lib/api/refusal';
import { myProjects } from '@/lib/api/services';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { PROJECT_STATUS_LABEL, TIMING_LABEL } from '@/lib/services-copy';
import { newProjectPath } from '@/lib/services-routes';

export default function MyProjectsScreen() {
  const theme = useTheme();
  const load = useCallback(() => myProjects(), []);
  const read = useDatingRead(load);
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  return (
    <Screen testID="my-projects-screen">
      <ScreenHeader
        title="Your quote requests"
        subtitle="Jobs you have asked businesses to quote for, newest first."
      />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
          <Button onPress={() => router.push(newProjectPath())} testID="projects-new">
            Start a new request
          </Button>
          {read.value !== null && isRefused(read.value) ? (
            <Text style={caption} testID="projects-refused">
              {read.value.message}
            </Text>
          ) : read.value === null || read.value.length === 0 ? (
            <Text style={caption} testID="projects-empty">
              You have not asked for a quote yet.
            </Text>
          ) : (
            read.value.map((project) => {
              const reached =
                project.status === 'draft'
                  ? 'not sent yet'
                  : `${String(project.leadCount)} ${project.leadCount === 1 ? 'business' : 'businesses'}`;
              return (
                <Card
                  variant="glass"
                  key={project.id}
                  onPress={() => router.push(serviceProjectPath(project.id) as Href)}
                  accessibilityLabel={`${project.title}, ${PROJECT_STATUS_LABEL[project.status]}, ${reached}`}
                  testID={`my-project-${project.id}`}
                >
                  <View style={{ gap: theme.space[1] }}>
                    <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                      {project.title}
                    </Text>
                    <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                      {`${project.locationLabel} · ${TIMING_LABEL[project.timing]} · ${reached}`}
                    </Text>
                    <View style={{ flexDirection: 'row' }}>
                      <Badge size="sm">{PROJECT_STATUS_LABEL[project.status]}</Badge>
                    </View>
                  </View>
                </Card>
              );
            })
          )}
          <Text style={caption}>
            To ask one business, open its page and choose Request a quote.
          </Text>
        </ScrollView>
      )}
    </Screen>
  );
}
