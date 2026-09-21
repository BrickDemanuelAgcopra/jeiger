/**
 * `PROF-4` · feature map §33 — profile guidance, photo feedback and Best Photo
 * (P84c's routes, the web's surface at P84e, the phone's here).
 *
 * ## Where it lives, and why that differs from the web
 *
 * `apps/web` puts both beside `/profile/preview`, because the question they
 * answer — *how does this look to somebody else?* — is already that page's.
 * The phone has no preview screen, and the nearest thing to it is the editor:
 * the advice is about the fields and the photographs, and this is where
 * somebody acts on it. So it sits at the foot of "Your profile", under a
 * heading of its own.
 *
 * ## Asked for, never read on load
 *
 * Both routes call a model synchronously and the photo one sends **pixels**,
 * billed per image. A read while opening the editor would bill a vendor every
 * time somebody looked at their own profile (PRD §12 q601). Two buttons, two
 * decisions.
 *
 * ## Best Photo highlights and never reorders
 *
 * There is no primary-photo column and no apply route (q594): "Best Photo" is
 * advice, and the owner reorders their own gallery if they agree. A button
 * here that reordered would make a machine's opinion part of the profile's
 * state, and would then need a second decision about what happens when the
 * model changes its mind.
 */

import { Image, Text, View } from 'react-native';
import {
  hasPhotoInsights,
  hasProfileGuidance,
  type MediaView,
  type PhotoInsights,
  type ProfileGuidance,
} from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { AiAnswer } from '@/components/ai/AiAnswer';
import { photoInsights, profileGuidance } from '@/lib/api/ai';
import { PROFILE_INSIGHTS_COPY as COPY } from '@/lib/ai/copy';
import { useAiAsk } from '@/lib/ai/use-ai-ask';

const THUMB = 56;

export function ProfileAiInsights({ photos }: { photos: readonly MediaView[] }) {
  const theme = useTheme();

  return (
    <View style={{ gap: theme.space[4] }} testID="profile-ai-insights">
      <View style={{ gap: theme.space[1] }}>
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.h3, color: theme.colors.foreground }}
        >
          {COPY.heading}
        </Text>
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          {COPY.advisory}
        </Text>
      </View>

      <GuidancePanel />
      <PhotoPanel photos={photos} />
    </View>
  );
}

function GuidancePanel() {
  const theme = useTheme();
  const ask = useAiAsk<ProfileGuidance>(profileGuidance, COPY.guidanceFailed);

  return (
    <View style={{ gap: theme.space[2] }}>
      <Button
        variant="secondary"
        onPress={ask.ask}
        loading={ask.pending}
        disabled={ask.pending}
        testID="profile-guidance-ask"
      >
        {COPY.guidanceButton}
      </Button>

      <AiAnswer
        ask={ask}
        deniedCopy={COPY.denied}
        unavailable={COPY.unavailable}
        hasContent={hasProfileGuidance}
        testID="profile-guidance"
      >
        {(answer) =>
          answer.tips.map((tip) => (
            <View key={tip.area} style={{ gap: theme.space[1] }}>
              {/* `label` is the **platform's** name for the area, never the
                  model's wording of it, so a tip and the editor above agree
                  about what the field is called. */}
              <Text style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}>
                {tip.label}
              </Text>
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                {tip.text}
              </Text>
            </View>
          ))
        }
      </AiAnswer>
    </View>
  );
}

function PhotoPanel({ photos }: { photos: readonly MediaView[] }) {
  const theme = useTheme();
  const ask = useAiAsk<PhotoInsights>(photoInsights, COPY.photosFailed);
  const byId = new Map(photos.map((photo) => [photo.id, photo]));

  return (
    <View style={{ gap: theme.space[2] }}>
      <Button
        variant="secondary"
        onPress={ask.ask}
        loading={ask.pending}
        // Nothing to look at is not an ask worth billing for, and a button that
        // could only ever answer "nothing" is worse than one that says why.
        disabled={ask.pending || photos.length === 0}
        testID="photo-insights-ask"
      >
        {COPY.photosButton}
      </Button>
      {photos.length === 0 ? (
        <Text
          style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}
          testID="photo-insights-no-photos"
        >
          {COPY.noPhotos}
        </Text>
      ) : null}

      <AiAnswer
        ask={ask}
        deniedCopy={COPY.denied}
        unavailable={COPY.unavailable}
        hasContent={hasPhotoInsights}
        testID="photo-insights"
      >
        {(answer) => (
          <View style={{ gap: theme.space[3] }}>
            {answer.best === null ? null : (
              <PhotoRow photo={byId.get(answer.best.mediaId)}>
                <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                  <Text style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}>
                    {`${COPY.bestPhoto} `}
                  </Text>
                  {answer.best.why}
                </Text>
              </PhotoRow>
            )}

            {answer.notes.map((note) => (
              <PhotoRow key={note.mediaId} photo={byId.get(note.mediaId)}>
                <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                  {note.text}
                </Text>
              </PhotoRow>
            ))}
          </View>
        )}
      </AiAnswer>
    </View>
  );
}

/**
 * A note beside the photograph it is about.
 *
 * A placeholder rather than nothing when the id does not resolve: the answer
 * was computed from the gallery as it was a moment ago, and a photo deleted
 * since would otherwise leave a sentence about no particular picture.
 */
function PhotoRow({
  photo,
  children,
}: {
  photo: MediaView | undefined;
  children: React.ReactNode;
}) {
  const theme = useTheme();
  const url = thumbUrlOf(photo);

  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[3] }}>
      {url === null ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            width: THUMB,
            height: THUMB,
            borderRadius: theme.radius.input,
            backgroundColor: theme.colors.surfaceMuted,
          }}
        />
      ) : (
        <Image
          // Decorative: the sentence beside it is the content, and a caption a
          // model wrote is not alternative text for the picture it describes.
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          source={{ uri: url }}
          style={{ width: THUMB, height: THUMB, borderRadius: theme.radius.input }}
        />
      )}
      <View style={{ flex: 1 }}>{children}</View>
    </View>
  );
}

/** The smallest rung with somewhere to fetch it from — `photoUrlOf`'s ladder, reversed. */
function thumbUrlOf(photo: MediaView | undefined): string | null {
  if (photo === undefined) return null;
  for (const rung of ['thumb', 'small', 'medium', 'large'] as const) {
    const variant = photo.variants[rung];
    const url = variant?.url ?? variant?.signedUrl;
    if (url !== undefined) return url;
  }
  return null;
}
