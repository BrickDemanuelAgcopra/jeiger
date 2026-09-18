/**
 * One person as a dating card draws them (P73; the web's `person-card-view.tsx`).
 *
 * Only what the public profile let through (`personCards`): a name, a photo,
 * the server's own badge labels, a distance when the viewer's location allows
 * one, and the "outside your filters" note when the deck is showing others
 * because the viewer asked it to. Nothing here is computed about the person.
 */

import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { Image } from 'expo-image';
import { Badge, useTheme } from '@jeiger/ui-native';

import type { PersonCard } from '@/lib/api/dating';

export function PersonCardView({
  person,
  children,
  testID,
}: {
  person: PersonCard;
  children?: ReactNode;
  testID?: string;
}) {
  const theme = useTheme();
  const name = person.name ?? 'Someone';

  return (
    <View
      style={{
        borderRadius: theme.radius.card,
        backgroundColor: theme.colors.surface,
        borderWidth: 1,
        borderColor: theme.colors.border,
        overflow: 'hidden',
      }}
      testID={testID ?? `person-card-${person.userId}`}
      accessibilityLabel={name}
    >
      {person.photoUrl === null ? (
        <View
          style={{
            aspectRatio: 4 / 5,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: theme.colors.surfaceMuted,
          }}
        >
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundSubtle }}>
            No photo yet
          </Text>
        </View>
      ) : (
        <Image
          source={{ uri: person.photoUrl }}
          style={{ width: '100%', aspectRatio: 4 / 5 }}
          contentFit="cover"
          accessibilityLabel={`Photo of ${name}`}
        />
      )}

      <View style={{ padding: theme.space[4], gap: theme.space[2] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
          <Text style={{ ...theme.type.h2, color: theme.colors.foreground }} testID="person-name">
            {name}
          </Text>
          {person.verified ? (
            <Badge tone="success" size="sm">
              Verified
            </Badge>
          ) : null}
        </View>

        {person.distanceKm === null ? null : (
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
            {`${String(Math.round(person.distanceKm))} km away`}
          </Text>
        )}
        {person.relaxed ? (
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            Outside your filters — shown because you asked to see others when you run out.
          </Text>
        ) : null}
        {person.bio === null ? null : (
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>{person.bio}</Text>
        )}
        {person.badges.length === 0 ? null : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[1] }}>
            {person.badges.map((label) => (
              <Badge key={label} size="sm">
                {label}
              </Badge>
            ))}
          </View>
        )}
        {children}
      </View>
    </View>
  );
}
