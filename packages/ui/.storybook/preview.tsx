import type { Decorator, Preview } from '@storybook/react-vite';
import { useEffect } from 'react';
import { THEME_ATTRIBUTE, THEMES } from '../src/tokens.js';
import './storybook.css';

/**
 * The imported system is dark-first and theme-switchable, so every story has to
 * be checkable in both. The toolbar writes `data-theme` on `<html>` — the same
 * attribute an app writes for an explicit user choice — rather than swapping a
 * class, so what Storybook exercises is the real mechanism.
 */
const withTheme: Decorator = (Story, context) => {
  const theme = context.globals['theme'] as string;

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute(THEME_ATTRIBUTE, theme);
    return () => root.removeAttribute(THEME_ATTRIBUTE);
  }, [theme]);

  return (
    <div data-theme={theme} className="bg-canvas p-6 text-foreground">
      <Story />
    </div>
  );
};

const preview: Preview = {
  parameters: {
    controls: { matchers: { color: /(background|color)$/i, date: /Date$/i } },
    // The stories are the design system's own reference rendering, so the
    // padding and background come from the decorator, not from Storybook's.
    layout: 'fullscreen',
    a11y: {
      // Fail the story rather than annotate it: an accessibility regression in
      // the design system reaches every surface built on it.
      test: 'error',
    },
  },
  globalTypes: {
    theme: {
      description: 'Colour theme',
      toolbar: {
        title: 'Theme',
        icon: 'circlehollow',
        items: THEMES.map((value) => ({ value, title: value })),
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'dark' },
  decorators: [withTheme],
};

export default preview;
