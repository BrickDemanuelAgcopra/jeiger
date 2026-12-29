/**
 * The one video of an upgraded profile's slideshow (TASK-328 · `PAGE-2`).
 *
 * A tile the size of a slide: the poster frame, when there is one, under a
 * Play button. Nothing of the video loads until that button is pressed — the
 * person opened a listing, not a film — and then the tile becomes a WebView
 * holding the page `videoPageHtml` writes: the platform's own controls,
 * muted, no script, no navigation.
 *
 * The WebView is hidden from Jest by `test/setup.ts`'s stand-in, so what a
 * test can hold is the tile, the press and the page's text; that it plays is
 * a device's to prove.
 */

import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { WebView } from 'react-native-webview';
import { Icon, useTheme } from '@jeiger/ui-native';

import type { SlideVideo } from '@/lib/profile-media';
import { videoPageHtml, videoPageMayLoad } from '@/lib/video-page';

export function ProfileVideo({
  video,
  label,
  width,
  height,
}: {
  readonly video: SlideVideo;
  /** The video's accessible name; it has no caption of its own. */
  readonly label: string;
  readonly width: number;
  readonly height: number;
}): React.JSX.Element {
  const theme = useTheme();
  const [playing, setPlaying] = useState(false);
  const background = theme.colors.surfaceSunken;
  const html = useMemo(
    () => videoPageHtml({ url: video.url, posterUrl: video.posterUrl, label, background }),
    [video.url, video.posterUrl, label, background],
  );
  const frame = {
    width,
    height,
    borderRadius: theme.radius.input,
    overflow: 'hidden' as const,
    backgroundColor: background,
  };

  if (playing) {
    return (
      <View style={frame} testID="profile-video-player">
        <WebView
          testID="profile-video-page"
          source={{ html }}
          originWhitelist={['about:blank']}
          onShouldStartLoadWithRequest={(request) => videoPageMayLoad(request.url)}
          javaScriptEnabled={false}
          domStorageEnabled={false}
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          setSupportMultipleWindows={false}
          allowsBackForwardNavigationGestures={false}
          style={{ flex: 1, backgroundColor: background }}
        />
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Play ${label}`}
      onPress={() => setPlaying(true)}
      style={{ ...frame, alignItems: 'center', justifyContent: 'center' }}
      testID="profile-video"
    >
      {video.posterUrl === null ? null : (
        <Image
          source={{ uri: video.posterUrl }}
          accessible={false}
          contentFit="cover"
          style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}
        />
      )}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[2],
          paddingHorizontal: theme.space[3],
          paddingVertical: theme.space[2],
          borderRadius: theme.radius.pill,
          backgroundColor: theme.colors.surface,
        }}
      >
        <Icon name="video" size={16} color={theme.colors.foreground} />
        <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>Play video</Text>
      </View>
    </Pressable>
  );
}
