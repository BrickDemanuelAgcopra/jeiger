/** The status bar's glyphs and the window behind the app, in the chosen theme (TASK-304). */

import { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useTheme } from '@jeiger/ui-native';

export function SystemBars() {
  const theme = useTheme();
  const canvas = theme.colors.canvas;

  // The window colour shows for a frame between two screens; left dark, a light
  // app would flash black on every push.
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(canvas).catch(() => undefined);
  }, [canvas]);

  // `expo-status-bar`'s `style` is a glyph colour, not a style object.
  // oxlint-disable-next-line style-prop-object
  return <StatusBar style={theme.name === 'light' ? 'dark' : 'light'} />;
}
