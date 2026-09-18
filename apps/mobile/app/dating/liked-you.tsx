/**
 * Liked You — people who already liked the viewer (`DATE-3`, P73).
 *
 * Where the `dating.new_like` and `dating.superswipe_received` pushes land
 * (`LIKED_YOU_DEEP_LINK`). Two shapes, and the difference is the API's:
 *
 * - **full** — who, their age, distance, signal and Note; "Like back" is a
 *   like, and a like back is an instant match;
 * - **blurred** — how many, and which signals, and nothing else. There is
 *   nothing to un-blur on this phone: the identifying facts are *absent* from
 *   the response (PRD §12 q394), and the notice words the `can()` step that
 *   withheld them.
 */

import { useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { DatingLikedYouFullItem, DatingLikedYouPage } from '@jeiger/contracts';
import { Badge, Button, Switch, useTheme } from '@jeiger/ui-native';

import { useDatingOutcome } from '@/components/dating/outcome';
import { Notice, RefusedSection, UpgradeNotice } from '@/components/dating/parts';
import { ErrorState, Loading } from '@/components/Screen';
import { isRefused, likedYou, refusalOf, swipe, type Read } from '@/lib/api/dating';
import { useDatingRead } from '@/lib/dating/use-dating-read';

const SIGNAL_COPY = { superswipe: 'SuperSwipe', note: 'Sent you a Note' } as const;

export default function LikedYouScreen() {
  const theme = useTheme();
  const { show } = useDatingOutcome();
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // The loader reads the switch through a ref, so flipping it can re-read at
  // once from the handler instead of waiting for a render to refresh a closure.
  const filter = useRef(false);
  const read = useDatingRead<Read<DatingLikedYouPage>>(() =>
    likedYou(filter.current ? { verifiedOnly: true } : {}),
  );

  if (read.value === undefined) {
    return read.error === null ? (
      <Loading />
    ) : (
      <ErrorState message={read.error} onRetry={() => void read.reload()} />
    );
  }

  const page = read.value;
  if (page === null) return <Notice>This list cannot be shown right now.</Notice>;
  if (isRefused(page)) {
    return (
      <View style={{ padding: theme.space[4] }}>
        <RefusedSection refused={page} feature="Liked You" />
      </View>
    );
  }

  const likeBack = async (item: DatingLikedYouFullItem): Promise<void> => {
    const name = item.displayName ?? 'Someone';
    setBusy(item.userId);
    try {
      const result = await swipe(item.userId, 'like');
      show(result.mutual ? { kind: 'match', name } : { kind: 'liked', name });
      await read.reload();
    } catch (caught) {
      show({ kind: 'refused', message: refusalOf(caught, 'That could not be sent.').message });
    } finally {
      setBusy(null);
    }
  };

  const count =
    page.total === 0
      ? 'Nobody new yet.'
      : page.total === 1
        ? '1 person likes you.'
        : `${String(page.total)} people like you.`;

  return (
    <ScrollView
      contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}
      testID="dating-liked-you"
    >
      <Text
        style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
        testID="liked-you-count"
      >
        {count}
      </Text>

      {page.mode === 'blurred' ? (
        <>
          <View
            style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}
            accessibilityLabel="People who liked you, hidden"
          >
            {page.items.map((item, index) => (
              <View
                key={`${item.likedAt}-${String(index)}`}
                style={{
                  width: theme.space[20],
                  height: theme.space[24],
                  borderRadius: theme.radius.card,
                  backgroundColor: theme.colors.surfaceMuted,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {item.signal === null ? null : <Badge size="sm">{SIGNAL_COPY[item.signal]}</Badge>}
              </View>
            ))}
          </View>
          <UpgradeNotice feature="Seeing who liked you" reason={page.reason} />
        </>
      ) : (
        <>
          <Switch
            label="Verified only"
            checked={verifiedOnly}
            onChange={(checked) => {
              filter.current = checked;
              setVerifiedOnly(checked);
              void read.reload();
            }}
          />
          {page.items.length === 0 ? (
            <Notice>Nobody matches these filters.</Notice>
          ) : (
            page.items.map((item) => (
              <View
                key={item.userId}
                style={{
                  gap: theme.space[2],
                  padding: theme.space[3],
                  borderRadius: theme.radius.card,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
                testID={`liked-you-${item.userId}`}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
                  <Text style={{ ...theme.type.h3, color: theme.colors.foreground, flex: 1 }}>
                    {item.displayName ?? 'Someone'}
                    {item.age === null ? '' : `, ${String(item.age)}`}
                  </Text>
                  {item.verified ? (
                    <Badge tone="success" size="sm">
                      Verified
                    </Badge>
                  ) : null}
                  {item.signal === null ? null : (
                    <Badge tone="uv" size="sm">
                      {SIGNAL_COPY[item.signal]}
                    </Badge>
                  )}
                </View>
                {item.distanceKm === null ? null : (
                  <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                    {`${String(Math.round(item.distanceKm))} km away`}
                  </Text>
                )}
                {item.note === null ? null : (
                  <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                    {item.note.text}
                  </Text>
                )}
                <Button
                  size="sm"
                  loading={busy === item.userId}
                  disabled={busy !== null}
                  onPress={() => void likeBack(item)}
                  accessibilityLabel={`Like ${item.displayName ?? 'Someone'} back`}
                >
                  Like back
                </Button>
              </View>
            ))
          )}
        </>
      )}
    </ScrollView>
  );
}
