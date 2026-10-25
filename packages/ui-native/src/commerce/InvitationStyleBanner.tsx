/**
 * An event's Invitation Style on the phone (TASK-172 · `EVT-15`; PRD §12
 * q1272) — the web's `InvitationStyleFrame`, in React Native.
 *
 * The same resolved style the API answers: the background, the **computed**
 * text colour (AA by construction, never chosen), the accent, and the poster —
 * an artwork drawn here with `react-native-svg` from the same six shapes as
 * the web's, or an uploaded poster's square still.
 *
 * Two honest differences from the web, recorded as follow-ups:
 *
 *  - **The font.** React Native cannot load the web's woff2 faces, so the
 *    title takes the nearest platform family (`serif`, the system face, …).
 *  - **The effect.** Not drawn yet; the banner is still. An animated poster
 *    shows its first frame, which is also what reduced motion asks for.
 */

import type { InvitationArt, InvitationFont, InvitationPoster } from '@jeiger/contracts';
import { Image, Platform, Text, View } from 'react-native';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';

import { useTheme } from '../ThemeProvider';

export interface InvitationStyleLook {
  readonly poster: InvitationPoster;
  readonly background: string;
  readonly accent: string;
  readonly foreground: string;
  readonly font: InvitationFont;
}

/** The nearest platform face for each style font (the web's are woff2 only). */
export const NATIVE_INVITATION_FONTS: Readonly<Record<InvitationFont, string | undefined>> = {
  classic: Platform.select({ ios: 'Georgia', default: 'serif' }),
  modern: undefined,
  friendly: Platform.select({ ios: 'Avenir Next Rounded', default: 'sans-serif-medium' }),
  script: Platform.select({ ios: 'Snell Roundhand', default: 'cursive' }),
  typewriter: Platform.select({ ios: 'Courier', default: 'monospace' }),
};

function Artwork({
  art,
  accent,
  line,
}: {
  readonly art: InvitationArt;
  readonly accent: string;
  readonly line: string;
}): React.JSX.Element {
  switch (art) {
    case 'balloons': {
      return (
        <G>
          <Ellipse cx="34" cy="38" rx="16" ry="20" fill={accent} />
          <Ellipse cx="62" cy="30" rx="16" ry="20" fill={accent} opacity={0.75} />
          <Ellipse cx="50" cy="52" rx="14" ry="18" fill={accent} opacity={0.55} />
          <Path
            d="M34 58 Q38 74 46 92 M62 50 Q58 72 50 92 M50 70 L50 92"
            stroke={line}
            strokeWidth={1.5}
            fill="none"
          />
        </G>
      );
    }
    case 'candles': {
      return (
        <G>
          {[28, 50, 72].map((x, index) => (
            <G key={x}>
              <Rect
                x={x - 5}
                y={40 + index * 6}
                width={10}
                height={44 - index * 6}
                rx={2}
                fill={accent}
              />
              <Path
                d={`M${x} ${32 + index * 6} q4 -6 0 -12 q-4 6 0 12`}
                fill={accent}
                opacity={0.7}
                stroke={line}
                strokeWidth={1}
              />
            </G>
          ))}
          <Path d="M14 86 H86" stroke={line} strokeWidth={2} />
        </G>
      );
    }
    case 'blanket': {
      return (
        <G>
          <Path d="M14 62 L50 44 L86 62 L50 80 Z" fill={accent} />
          <Path
            d="M23 57.5 L59 75.5 M32 53 L68 71 M41 48.5 L77 66.5 M23 66.5 L59 48.5 M32 71 L68 53 M41 75.5 L77 57.5"
            stroke={line}
            strokeWidth={1}
            opacity={0.6}
          />
          <Circle cx="72" cy="26" r="9" fill={accent} opacity={0.6} />
        </G>
      );
    }
    case 'dice': {
      return (
        <G>
          <Rect
            x="18"
            y="30"
            width="34"
            height="34"
            rx="6"
            fill={accent}
            rotation={-10}
            origin="35, 47"
          />
          <Rect
            x="50"
            y="42"
            width="32"
            height="32"
            rx="6"
            fill={accent}
            opacity={0.7}
            rotation={12}
            origin="66, 58"
          />
          {[
            [28, 40],
            [42, 52],
            [35, 46],
            [60, 52],
            [72, 64],
          ].map(([cx, cy]) => (
            <Circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="2.6" fill={line} />
          ))}
        </G>
      );
    }
    case 'glasses': {
      return (
        <G>
          <Path d="M26 24 H46 L42 52 Q36 58 30 52 Z" fill={accent} />
          <Path d="M54 24 H74 L70 52 Q64 58 58 52 Z" fill={accent} opacity={0.7} />
          <Path d="M36 56 V80 M28 80 H44 M64 56 V80 M56 80 H72" stroke={line} strokeWidth={2} />
          <Path d="M44 18 L50 10 M50 18 L56 10" stroke={line} strokeWidth={1.5} />
        </G>
      );
    }
    case 'rocket': {
      return (
        <G>
          <Path d="M50 12 Q66 30 62 62 H38 Q34 30 50 12 Z" fill={accent} />
          <Circle cx="50" cy="38" r="7" fill="none" stroke={line} strokeWidth={2} />
          <Path d="M38 52 L26 70 L38 64 M62 52 L74 70 L62 64" fill={accent} opacity={0.7} />
          <Path d="M44 66 Q50 86 56 66" fill={accent} opacity={0.5} stroke={line} strokeWidth={1} />
        </G>
      );
    }
  }
}

export interface InvitationStyleBannerProps {
  readonly look: InvitationStyleLook;
  readonly title: string;
  /** Read aloud for an uploaded poster; artwork is decorative. */
  readonly posterLabel: string;
  readonly testID?: string;
}

export function InvitationStyleBanner({
  look,
  title,
  posterLabel,
  testID = 'invitation-style',
}: InvitationStyleBannerProps): React.JSX.Element {
  const theme = useTheme();
  const side = 96;
  return (
    <View
      testID={testID}
      style={{
        backgroundColor: look.background,
        borderRadius: theme.radius.lg,
        padding: theme.space[4],
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space[4],
      }}
    >
      {look.poster.kind === 'art' ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          testID="invitation-art"
          style={{ width: side, height: side }}
        >
          <Svg width={side} height={side} viewBox="0 0 100 100">
            <Artwork art={look.poster.art} accent={look.accent} line={look.foreground} />
          </Svg>
        </View>
      ) : look.poster.kind === 'media' ? (
        <Image
          testID="invitation-poster"
          source={{ uri: look.poster.url }}
          accessibilityLabel={posterLabel}
          style={{ width: side, height: side, borderRadius: theme.radius.md }}
        />
      ) : null}
      <Text
        accessibilityRole="header"
        style={{
          ...theme.type.title,
          color: look.foreground,
          flex: 1,
          ...(NATIVE_INVITATION_FONTS[look.font] === undefined
            ? {}
            : { fontFamily: NATIVE_INVITATION_FONTS[look.font] }),
        }}
      >
        {title}
      </Text>
    </View>
  );
}
