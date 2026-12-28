/** One row of a business list: what it is, where it is, and whether it leaves the app. */

import { Text, View } from 'react-native';
import { Badge, Card, Icon, useTheme, type IconName } from '@jeiger/ui-native';

export function LinkRow({
  icon,
  label,
  detail,
  badge,
  external = false,
  onPress,
  testID,
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly detail?: string;
  readonly badge?: string;
  /** Opens the browser. */
  readonly external?: boolean;
  readonly onPress: () => void;
  readonly testID: string;
}) {
  const theme = useTheme();
  return (
    <Card
      variant="glass"
      padding={0}
      accessibilityRole="link"
      accessibilityLabel={[label, detail, badge, external ? 'opens in the browser' : undefined]
        .filter((part) => part !== undefined && part !== '')
        .join(', ')}
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space[3],
        minHeight: theme.control.lg,
        paddingHorizontal: theme.space[4],
        paddingVertical: theme.space[3],
      }}
      testID={testID}
    >
      <Icon name={icon} size={18} color={theme.colors.foregroundMuted} />
      <View style={{ flex: 1, gap: theme.space[1] }}>
        <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>{label}</Text>
        {detail === undefined || detail === '' ? null : (
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            {detail}
          </Text>
        )}
      </View>
      {badge === undefined ? null : <Badge size="sm">{badge}</Badge>}
      <Icon
        name={external ? 'external-link' : 'chevron-right'}
        size={18}
        color={theme.colors.foregroundSubtle}
      />
    </Card>
  );
}
