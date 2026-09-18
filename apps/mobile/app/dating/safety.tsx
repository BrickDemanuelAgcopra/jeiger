/**
 * The safety centre — the tools that keep dating safe, in one place (P73).
 *
 * It links and adds nothing (PRD §12 q431): every tool lives where it acts —
 * verification in Settings, Share Date on a confirmed Date Event, Snooze and
 * Incognito beside Travel, unmatch and report on a match, block in a chat.
 */

import { ScrollView, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { Button, useTheme } from '@jeiger/ui-native';

import { VERIFICATION_DEEP_LINK } from '@jeiger/contracts';

const TOOLS: readonly { heading: string; explain: string; link: string; href: Href }[] = [
  {
    heading: 'Verify yourself',
    explain: 'A verified badge tells matches you are who your photos say.',
    link: 'Photo and ID verification',
    href: VERIFICATION_DEEP_LINK as Href,
  },
  {
    heading: 'Share Date',
    explain:
      'Send the time and place of a confirmed Date Event to someone you trust. The link always shows the date as it is now, and you can turn it off.',
    link: 'Your events',
    href: '/events',
  },
  {
    heading: 'Snooze and Incognito',
    explain: 'Take a break without losing your chats, or be seen only by the people you like.',
    link: 'Snooze and Incognito settings',
    href: '/dating/settings',
  },
  {
    heading: 'Unmatch and report',
    explain: 'End a match at any time, and tell our team if something was wrong.',
    link: 'Your matches',
    href: '/dating/matches',
  },
  {
    heading: 'Block and report',
    explain: 'Block anyone from a conversation; they cannot message you again.',
    link: 'Your messages',
    href: '/(tabs)/messages',
  },
  {
    heading: 'Review Before You Send',
    explain: 'Where it is switched on, a message that may hurt is flagged before it is sent.',
    link: 'Your messages',
    href: '/(tabs)/messages',
  },
];

export default function SafetyScreen() {
  const theme = useTheme();
  return (
    <ScrollView
      contentContainerStyle={{ padding: theme.space[4], gap: theme.space[5] }}
      testID="dating-safety"
    >
      {TOOLS.map((tool) => (
        <View key={tool.heading} style={{ gap: theme.space[2] }}>
          <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>{tool.heading}</Text>
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            {tool.explain}
          </Text>
          <Button size="sm" variant="outline" onPress={() => router.push(tool.href)}>
            {tool.link}
          </Button>
        </View>
      ))}
    </ScrollView>
  );
}
