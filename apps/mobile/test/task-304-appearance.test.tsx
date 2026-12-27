/** TASK-304 · Settings ▸ Appearance: Light, Dark or System, applied at once and remembered. */

import { Appearance, Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider, useTheme } from '@jeiger/ui-native';

const mockStore = new Map<string, string>();
jest.mock('@/lib/session/secure-store', () => ({
  loadPreference: jest.fn(async (name: string) => mockStore.get(name) ?? null),
  savePreference: jest.fn(async (name: string, value: string) => void mockStore.set(name, value)),
}));

import { AppearanceSection } from '@/components/AppearanceSection';
import { loadAppearance, rememberAppearance } from '@/lib/appearance';
import { loadPreference } from '@/lib/session/secure-store';

function Shown() {
  return <Text testID="shown">{useTheme().name}</Text>;
}

let setColorScheme: jest.SpyInstance;
beforeEach(() => {
  mockStore.clear();
  setColorScheme = jest.spyOn(Appearance, 'setColorScheme').mockImplementation(() => undefined);
});
afterEach(() => setColorScheme.mockRestore());

describe('appearance', () => {
  it('starts dark until somebody chooses, and survives a store that cannot be read', async () => {
    expect(await loadAppearance()).toBe('dark');
    jest.mocked(loadPreference).mockRejectedValueOnce(new Error('locked'));
    expect(await loadAppearance()).toBe('dark');
    mockStore.set('appearance', 'sepia');
    expect(await loadAppearance()).toBe('dark');
  });

  it('turns the app light at once, and the next launch opens light', async () => {
    await render(
      <ThemeProvider initial="dark" onSchemeChange={rememberAppearance}>
        <AppearanceSection />
        <Shown />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('shown')).toHaveTextContent('dark');
    await fireEvent.press(screen.getByRole('tab', { name: 'Light' }));
    expect(screen.getByTestId('shown')).toHaveTextContent('light');
    expect(setColorScheme).toHaveBeenLastCalledWith('light');
    expect(await loadAppearance()).toBe('light');
  });

  it('hands the choice back to the phone under System', async () => {
    mockStore.set('appearance', 'system');
    expect(await loadAppearance()).toBe('system');
    expect(setColorScheme).toHaveBeenLastCalledWith('unspecified');
  });
});
