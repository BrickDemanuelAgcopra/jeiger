/** The small pieces the booking screens share (TASK-311 · `BIZ-14`). */

import type { ReactNode } from 'react';
import { Linking, Text, View } from 'react-native';
import { router } from 'expo-router';
import { dashboardPath } from '@jeiger/contracts';
import { Badge, Button, GlassSurface, useTheme, type BadgeTone } from '@jeiger/ui-native';

import { Chip } from '@/components/restaurant/parts';

/** One booking or party: a title, its status, and what follows. */
export function BookingCard({
  title,
  status,
  children,
  testID,
}: {
  readonly title: string;
  readonly status: { readonly label: string; readonly tone: BadgeTone };
  readonly children: ReactNode;
  readonly testID: string;
}) {
  const theme = useTheme();
  return (
    <GlassSurface padding={theme.space[4]} testID={testID}>
      <View style={{ gap: theme.space[2] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
          <Text style={{ ...theme.type.title, color: theme.colors.foreground, flex: 1 }}>
            {title}
          </Text>
          <Badge size="sm" tone={status.tone}>
            {status.label}
          </Badge>
        </View>
        {children}
      </View>
    </GlassSurface>
  );
}

/** One line of facts; nothing for an empty one. */
export function Line({
  parts,
  muted = false,
  testID,
}: {
  readonly parts: readonly (string | null | undefined)[];
  readonly muted?: boolean;
  readonly testID?: string;
}) {
  const theme = useTheme();
  const text = parts.filter((part) => part !== null && part !== undefined && part !== '');
  if (text.length === 0) return null;
  return (
    <Text
      style={{
        ...theme.type.bodySm,
        color: muted ? theme.colors.foregroundMuted : theme.colors.foreground,
      }}
      testID={testID}
    >
      {text.join(' · ')}
    </Text>
  );
}

export function CallButton({
  phone,
  name,
  testID,
}: {
  readonly phone: string;
  readonly name: string;
  readonly testID: string;
}) {
  return (
    <Button
      size="sm"
      variant="ghost"
      accessibilityLabel={`Call ${name} on ${phone}`}
      onPress={() => void Linking.openURL(`tel:${phone}`)}
      testID={testID}
    >
      {phone}
    </Button>
  );
}

/** What went wrong, or what was done. */
export function Notice({
  message,
  tone = 'danger',
  testID,
}: {
  readonly message: string | null;
  readonly tone?: 'danger' | 'success';
  readonly testID: string;
}) {
  const theme = useTheme();
  if (message === null) return null;
  return (
    <Text
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={{ ...theme.type.bodySm, color: theme.colors[tone] }}
      testID={testID}
    >
      {message}
    </Text>
  );
}

/** The book and the line, one section. `replace`, so Back leaves the section. */
export function BookTabs({
  businessId,
  active,
}: {
  readonly businessId: string;
  readonly active: 'book' | 'waitlist';
}) {
  const theme = useTheme();
  const open = (tab: 'book' | 'waitlist'): void => {
    if (tab === active) return;
    const segments = tab === 'book' ? ['reservations'] : ['reservations', 'waitlist'];
    router.replace(dashboardPath(businessId, ...segments) as never);
  };
  return (
    <View
      style={{
        flexDirection: 'row',
        gap: theme.space[2],
        paddingHorizontal: theme.space[3],
        paddingBottom: theme.space[2],
      }}
    >
      <Chip
        label="Book"
        selected={active === 'book'}
        onPress={() => open('book')}
        testID="tab-book"
      />
      <Chip
        label="Waitlist"
        selected={active === 'waitlist'}
        onPress={() => open('waitlist')}
        testID="tab-waitlist"
      />
    </View>
  );
}
