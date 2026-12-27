/** Settings ▸ Appearance: Light, Dark or System, applied at once (TASK-304). */

import { Text, View } from 'react-native';
import { GlassSurface, Tabs, useTheme, useThemeScheme } from '@jeiger/ui-native';

import { APPEARANCE_OPTIONS } from '@/lib/appearance';

export function AppearanceSection() {
  const theme = useTheme();
  const { scheme, setScheme } = useThemeScheme();

  return (
    <GlassSurface>
      <View style={{ gap: theme.space[3] }}>
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.title, color: theme.colors.foreground }}
        >
          Appearance
        </Text>
        <Tabs
          variant="segmented"
          label="Appearance"
          items={APPEARANCE_OPTIONS}
          value={scheme}
          onChange={setScheme}
          testID="appearance"
        />
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          System follows your phone’s own light or dark setting.
        </Text>
      </View>
    </GlassSurface>
  );
}
