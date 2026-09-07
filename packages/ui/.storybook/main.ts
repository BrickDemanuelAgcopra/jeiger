import tailwindcss from '@tailwindcss/vite';
import type { StorybookConfig } from '@storybook/react-vite';

/**
 * Storybook is the reference implementation of the imported design system: it
 * renders `ui_kits/consumer-web/index.html` from the Claude Design project out
 * of this package's own components and fixtures, so a drift between the design
 * and the code is visible rather than argued about.
 *
 * It is also the only place the package's CSS is actually *compiled*. Nothing
 * else here runs Tailwind — `packages/ui` ships source, and the app that
 * consumes it compiles the utilities — so without this, a class that resolves
 * to nothing would go unnoticed until P28.
 */
const config: StorybookConfig = {
  stories: ['../src/**/*.stories.@(ts|tsx)'],
  addons: ['@storybook/addon-a11y'],
  framework: {
    name: '@storybook/react-vite',
    options: {},
  },
  // The Tailwind plugin compiles `.storybook/storybook.css`, which pulls in the
  // generated preset and this package's component styles in the same order an
  // app does.
  viteFinal: (viteConfig) => ({
    ...viteConfig,
    plugins: [...(viteConfig.plugins ?? []), tailwindcss()],
  }),
  typescript: {
    // `react-docgen`, not `react-docgen-typescript`: the latter builds its own
    // TypeScript program through the compiler's legacy API, which the
    // TypeScript 7 the repo pins no longer exposes — it fails at config time
    // with `Cannot read properties of undefined (reading 'fileExists')`.
    // `react-docgen` parses the source instead, so prop tables still come from
    // the component rather than from a duplicated argTypes block.
    reactDocgen: 'react-docgen',
  },
};

export default config;
