/**
 * `jeiger://biz/:slug/quote` — request a quote from one business (TASK-094f ·
 * `SVC-1`, `BIZ-5`'s Request Quote button; feature map §21 row 2 "send to one /
 * multiple businesses"; the web's `/biz/:slug/quote`).
 *
 * Two ways in, and both end on a request's screen: start a new request for
 * this business, or send one already written to it as well — which is how one
 * request reaches several businesses. Whether this business takes it is the
 * API's answer at the send (`can('raq')` on its owner's plan, its own
 * accepting switch), drawn as that business's refusal; this screen asks
 * nothing on its behalf.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { serviceDeliveryRefusalsOf, type ServiceProject } from '@jeiger/contracts';
import { Button, Card, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { ApiError } from '@/lib/api/client';
import { business as listing } from '@/lib/api/discovery';
import { isRefused, refusalOf } from '@/lib/api/refusal';
import { myProjects, sendProject } from '@/lib/api/services';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import {
  DELIVERY_REFUSAL_LABEL,
  PROJECT_STATUS_LABEL,
  serviceRefusalSentence,
} from '@/lib/services-copy';
import { newProjectPath, projectScreenPath } from '@/lib/services-routes';

export default function BusinessQuoteScreen() {
  const theme = useTheme();
  const { slug } = useLocalSearchParams<{ slug: string }>();

  const load = useCallback(async () => {
    const target = await listing(slug);
    const [drafts, open] = await Promise.all([myProjects('draft'), myProjects('open')]);
    const live = [
      ...(drafts === null || isRefused(drafts) ? [] : drafts),
      ...(open === null || isRefused(open) ? [] : open),
    ];
    return { target, live };
  }, [slug]);
  const read = useDatingRead(load);

  if (read.value === undefined) {
    return (
      <Screen testID="quote-screen">
        <ScreenHeader title="Request a quote" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }
  const { target, live } = read.value;

  return (
    <Screen testID="quote-screen">
      <ScreenHeader
        title={`Ask ${target.name} for a quote`}
        subtitle={`Describe the job once. ${target.name} answers with a price, and so can others you send it to.`}
      />
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}>
        <Button
          onPress={() =>
            router.push(
              newProjectPath({
                business: target.id,
                ...(target.primaryCategoryId === null
                  ? {}
                  : { category: target.primaryCategoryId }),
              }),
            )
          }
          testID="quote-start"
        >
          Start a new request
        </Button>
        {live.length === 0 ? null : (
          <View style={{ gap: theme.space[3] }}>
            <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>
              Or send a request you have already written
            </Text>
            {live.map((project) => (
              <ExistingProject
                key={project.id}
                project={project}
                business={{ id: target.id, name: target.name }}
              />
            ))}
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}

function ExistingProject({
  project,
  business,
}: {
  readonly project: ServiceProject;
  readonly business: { readonly id: string; readonly name: string };
}): React.JSX.Element {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);

  const send = async (): Promise<void> => {
    setBusy(true);
    setSaid(null);
    try {
      const result = await sendProject(project.id, [business.id], project.nearbyOptIn);
      const refused = result.refused.find((entry) => entry.businessId === business.id);
      setSaid(
        refused === undefined
          ? { ok: true, text: `Sent to ${business.name}.` }
          : { ok: false, text: `${business.name} — ${DELIVERY_REFUSAL_LABEL[refused.reason]}` },
      );
    } catch (caught) {
      const refused =
        caught instanceof ApiError
          ? serviceDeliveryRefusalsOf(caught.envelope.details).find(
              (entry) => entry.businessId === business.id,
            )
          : undefined;
      const refusal = refusalOf(caught, 'That request could not be sent.');
      setSaid({
        ok: false,
        text:
          refused === undefined
            ? serviceRefusalSentence(refusal.code, refusal.message)
            : `${business.name} — ${DELIVERY_REFUSAL_LABEL[refused.reason]}`,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card variant="outline" testID={`quote-existing-${project.id}`}>
      <View style={{ gap: theme.space[2] }}>
        <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>{project.title}</Text>
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
          {PROJECT_STATUS_LABEL[project.status]}
        </Text>
        {said === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{
              ...theme.type.bodySm,
              color: said.ok ? theme.colors.foreground : theme.colors.danger,
            }}
            testID="quote-existing-result"
          >
            {said.text}
          </Text>
        )}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          <Button size="sm" loading={busy} onPress={() => void send()} testID="quote-existing-send">
            {`Send to ${business.name}`}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onPress={() => router.push(projectScreenPath(project.id))}
          >
            Open
          </Button>
        </View>
      </View>
    </Card>
  );
}
