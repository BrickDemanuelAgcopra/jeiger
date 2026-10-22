import { render, screen } from '@testing-library/react-native';
import { Appearance, Text } from 'react-native';

import { ThemeProvider, useTheme } from '../src/ThemeProvider';
import { makeTheme } from '../src/theme';

/**
 * Dark is what an app ships (TASK-117t, ADR-012): the first screen is dark
 * whatever the OS prefers, and only an app that asks for `system` follows it.
 */

function Probe() {
  const theme = useTheme();
  return <Text testID="probe">{theme.colors.canvas}</Text>;
}

describe('ThemeProvider default', () => {
  beforeEach(() => {
    jest.spyOn(Appearance, 'getColorScheme').mockReturnValue('light');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is dark under an OS light preference', async () => {
    await render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('probe')).toHaveTextContent(makeTheme('dark').colors.canvas);
  });

  it('follows the OS only when asked for system', async () => {
    await render(
      <ThemeProvider initial="system">
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('probe')).toHaveTextContent(makeTheme('light').colors.canvas);
  });
});
