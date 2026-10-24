/**
 * `jeiger://settings/recommendations` — the links you have sent (`PROF-6`;
 * P87f · TASK-087f, over P87d's API; ADR-109).
 *
 * ## It exists so that withdrawing one has a caller here
 *
 * The phone is where §2 says a recommendation is made, and `DELETE
 * /me/recommendations/:id` is deliberately never gated by the feature flag —
 * switching the capability off must stop new introductions rather than strip
 * somebody of the ability to withdraw one they already made. A person who minted
 * a link on their phone and wants it back should not have to find a browser.
 *
 * ## It shows no link, ever
 *
 * The row keeps a SHA-256; the URL existed once, in the answer to the mint, and
 * was handed to the share sheet there. So this screen shows what **became** of
 * each one — sent, read, answered, withdrawn, expired — and never a link. The
 * words for that come from `recommendationStateOf` in `@jeiger/contracts`,
 * which the web's list uses too: "is this link still live?" has one answer.
 *
 * `recommendationRevocable` is likewise the contracts': an **expired** link is
 * still revocable, because the API accepts it and because withdrawing is about
 * the sender's intent rather than about whether the link would still work.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import {
  recommendationRevocable,
  recommendationStateOf,
  type ProfileRecommendation,
  type RecommendationState,
} from '@jeiger/contracts';
import { Badge, Button, Card, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { refusalOf } from '@/lib/api/refusal';
import { revokeRecommendation, sentRecommendations } from '@/lib/api/recommendations';
import { useDatingRead } from '@/lib/dating/use-dating-read';

/** One word a row shows. Copy, over the contracts' closed set. */
const STATE_LABELS: Readonly<Record<RecommendationState, string>> = Object.freeze({
  sent: 'Sent',
  opened: 'Read',
  accepted: 'Answered',
  revoked: 'Turned off',
  expired: 'Expired',
});

export default function SentRecommendationsScreen() {
  const theme = useTheme();
  const read = useDatingRead(useCallback(() => sentRecommendations(), []));
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  const turnOff = useCallback(
    async (id: string): Promise<void> => {
      setBusy(id);
      setMessage(null);
      try {
        await revokeRecommendation(id);
        await read.reload();
        setMessage('That link is off.');
      } catch (caught) {
        setMessage(refusalOf(caught, 'That link could not be turned off.').message);
      } finally {
        setBusy(null);
      }
    },
    [read],
  );

  if (read.value === undefined) {
    return (
      <Screen testID="sent-recommendations-screen">
        <ScreenHeader title="Recommendations" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const now = new Date();
  const links: readonly ProfileRecommendation[] = read.value;

  return (
    <Screen insetBottom testID="sent-recommendations-screen">
      <ScreenHeader title="Recommendations" />
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
        <Text style={caption}>
          Each of these was a link you sent to one person. The links themselves are not kept, so
          they are not shown here.
        </Text>

        {message === null ? null : (
          <Text accessibilityLiveRegion="polite" style={caption} testID="recommendations-message">
            {message}
          </Text>
        )}

        {links.length === 0 ? (
          <Text style={caption} testID="recommendations-none">
            You have not recommended anybody yet.
          </Text>
        ) : (
          links.map((link) => {
            const state = recommendationStateOf(link, now);
            return (
              <Card variant="glass" key={link.id} testID={`recommendation-${link.id}`}>
                <View style={{ gap: theme.space[2] }}>
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: theme.space[2],
                    }}
                  >
                    <Text
                      style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}
                      testID={`recommendation-subject-${link.id}`}
                    >
                      {link.subjectDisplayName ?? 'Someone'}
                    </Text>
                    <Badge size="sm" testID={`recommendation-state-${link.id}`}>
                      {STATE_LABELS[state]}
                    </Badge>
                  </View>
                  <Text style={caption}>
                    {`Sent ${new Date(link.createdAt).toLocaleDateString()}`}
                  </Text>
                  {recommendationRevocable(link) ? (
                    <Button
                      size="sm"
                      variant="danger"
                      loading={busy === link.id}
                      onPress={() => void turnOff(link.id)}
                      testID={`recommendation-revoke-${link.id}`}
                    >
                      Turn this link off
                    </Button>
                  ) : null}
                </View>
              </Card>
            );
          })
        )}
      </ScrollView>
    </Screen>
  );
}
