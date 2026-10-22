/**
 * "Recommend to a friend" — the sharer's control (`PROF-6`, feature map §2
 * row 22; P87f · TASK-087f, over P87d's API; ADR-109, ADR-110).
 *
 * §2 calls this an **app-only deep link**, so the phone is the surface it was
 * written for: the OS share sheet is the real address book, and handing a link
 * to it is what "recommend to a friend" means on a phone.
 *
 * ## The link is shown once, and never shown at all
 *
 * `POST /profiles/:userId/recommendations` is the only answer that carries the
 * URL — the row keeps a SHA-256 — so the panel hands it to `Share.share` the
 * moment it arrives and then drops it. There is nothing to copy afterwards and
 * nothing to re-read, which is why the sent-links screen shows what became of
 * each link and never a link. `ShareDatePanel` established this shape at P73;
 * the difference is that a recommendation is **single-use**, so a second friend
 * needs a second press and both links keep working (q674).
 *
 * ## It shares the `url`, not the `appUrl`
 *
 * The mint answers both: `https://jeiger.com/r?t=…`, which universal-links into
 * the app, and `jeiger://r?t=…`, which does not exist for anybody who has not
 * installed it. P87e's web panel predicted the phone would hand the share sheet
 * the second one. It does not, and the reason is what the sheet is for: the
 * recipient is a friend in somebody's messaging app, and `jeiger://…` arrives
 * there as an unclickable string for every one of them who has not got JEIGER
 * yet — which is most of the point of recommending a profile. The https form
 * opens the app for the people who have it and a page inviting them to get it
 * for the people who have not.
 *
 * That leaves `appUrl` with no caller on any surface, which is recorded as an
 * open question rather than worked around here.
 *
 * ## Nothing here decides whether the profile may be recommended
 *
 * The subject's own `allowProfileSharing` is the API's answer and arrives as
 * `sharing_off` — worded rather than hidden, because the sharer can already see
 * the profile and a 404 would teach them nothing about a deliberate choice
 * somebody made.
 */

import { useCallback, useState } from 'react';
import { Share, Text, View } from 'react-native';
import { router } from 'expo-router';
import { RECOMMENDATION_MINT_MESSAGES, type RecommendationMintRefusal } from '@jeiger/contracts';
import { Button, GlassSurface, Icon, useTheme } from '@jeiger/ui-native';

import { recommendProfile } from '@/lib/api/recommendations';
import { refusalOf } from '@/lib/api/refusal';

function mintMessage(code: string, apiMessage: string): string {
  // The API's own sentence, with the contracts' catalogue as the fallback for
  // a deployment whose message is empty — one wording for two surfaces.
  if (apiMessage.trim().length > 0) return apiMessage;
  return (
    RECOMMENDATION_MINT_MESSAGES[code as RecommendationMintRefusal] ??
    'That could not be recommended.'
  );
}

export function RecommendPanel({
  userId,
  displayName,
  mine,
}: {
  readonly userId: string;
  readonly displayName: string;
  /**
   * Whether this is the viewer's own profile.
   *
   * §2's Consumer column is "Share", which in the source product is how you
   * hand out your own, and the sharing switch is the **subject's** either way
   * (q677). Only the wording differs: telling somebody that they decide
   * whether their own profile may be shared is a strange thing to say to them.
   */
  readonly mine: boolean;
}) {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  const recommend = useCallback(async (): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      const created = await recommendProfile(userId);
      // The only moment the link exists here. See the header.
      await Share.share({ message: created.url, url: created.url });
      setMessage(
        'Your link is ready to send. It works once, and only for the person you send it to.',
      );
    } catch (caught) {
      const refused = refusalOf(caught, 'That could not be recommended.');
      setMessage(mintMessage(refused.code, refused.message));
    } finally {
      setBusy(false);
    }
  }, [userId]);

  return (
    <GlassSurface testID="recommend-panel">
      <View style={{ gap: theme.space[3] }}>
        <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>
          {mine ? 'Share your profile' : 'Recommend to a friend'}
        </Text>
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          {mine
            ? 'Send a friend a link to your profile. It works once, and you can turn it off.'
            : `Send a friend a link to ${displayName}. It works once, for one person, and ${displayName} decides whether their profile may be shared.`}
        </Text>

        {message === null ? null : (
          <Text accessibilityLiveRegion="polite" style={caption} testID="recommend-message">
            {message}
          </Text>
        )}

        <Button
          variant="uv"
          iconLeft={<Icon name="share-2" />}
          loading={busy}
          onPress={() => void recommend()}
          testID="recommend-share"
        >
          {mine ? 'Share my profile' : 'Recommend'}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => router.push('/settings/recommendations')}
          testID="recommend-sent-links"
        >
          Links you have sent
        </Button>
      </View>
    </GlassSurface>
  );
}
