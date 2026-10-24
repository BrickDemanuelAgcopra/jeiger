/**
 * `jeiger://dues` — _My dues_ (TASK-103c · `RSVP-5`; feature map §14 row 7,
 * Consumer column).
 *
 * Every group the account pays, or has paid, dues to (`GET /me/dues`), each
 * named from the group's own read — what this viewer may see — and opening the
 * group screen, where the dues card draws the controls. Nothing is paid or
 * stopped here, so there is one place on the phone where that happens.
 */

import { useCallback } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Badge, Card, formatMoney, useTheme } from '@jeiger/ui-native';
import type { Group, MemberDues } from '@jeiger/contracts';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { myDues } from '@/lib/api/giving';
import * as groups from '@/lib/api/groups';
import { isRefused, type Read } from '@/lib/api/refusal';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { duesStatusLine, INTERVAL_NAMES, MEMBER_DUES_BADGES } from '@/lib/giving-copy';

interface Row {
  readonly dues: MemberDues;
  readonly group: Group | null;
}

async function load(): Promise<Read<readonly Row[]>> {
  const dues = await myDues();
  if (dues === null || isRefused(dues)) return dues;
  // `GET /groups/:idOrSlug` takes an id; a group this viewer can no longer see is `null`.
  return Promise.all(
    dues.map(async (row) => ({
      dues: row,
      group: await groups.group(row.groupId).catch(() => null),
    })),
  );
}

export default function MyDuesScreen() {
  const theme = useTheme();
  const read = useDatingRead(useCallback(async () => load(), []));
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  return (
    <Screen insetBottom testID="my-dues-screen">
      <ScreenHeader title="My dues" />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
          {isRefused(read.value) ? (
            <Text style={caption} testID="my-dues-refused">
              {read.value.message}
            </Text>
          ) : read.value === null || read.value.length === 0 ? (
            <Text style={caption} testID="my-dues-empty">
              You don’t pay dues to any group.
            </Text>
          ) : (
            read.value.map(({ dues, group }) => (
              <Pressable
                key={dues.id}
                accessibilityRole={group === null ? undefined : 'link'}
                accessibilityLabel={group === null ? undefined : `Open ${group.name}`}
                disabled={group === null}
                onPress={() => {
                  if (group !== null) router.push(`/groups/${encodeURIComponent(group.slug)}`);
                }}
                testID="my-dues-row"
              >
                <Card variant="glass">
                  <View style={{ gap: theme.space[1] }}>
                    <View
                      style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
                    >
                      <Text style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}>
                        {group?.name ?? 'A group you can no longer see'}
                      </Text>
                      <Badge size="sm">{MEMBER_DUES_BADGES[dues.status]}</Badge>
                    </View>
                    <Text style={caption}>{INTERVAL_NAMES[dues.interval]}</Text>
                    <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                      {duesStatusLine(dues)}
                    </Text>
                    {dues.openCharge === null || dues.status === 'pending' ? null : (
                      <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                        {`Owed: ${formatMoney(dues.openCharge.totalMinor, dues.openCharge.currency)}`}
                      </Text>
                    )}
                  </View>
                </Card>
              </Pressable>
            ))
          )}
        </ScrollView>
      )}
    </Screen>
  );
}
