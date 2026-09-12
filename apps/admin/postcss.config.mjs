/**
 * Tailwind v4 runs as a PostCSS plugin and needs nothing else.
 *
 * No autoprefixer: v4 handles vendor prefixing itself against the browser
 * targets Next declares, and a second prefixer would fight it. No nesting
 * plugin either — v4 has nesting built in.
 */
const config = {
  plugins: {
    '@tailwindcss/postcss': {},
  },
};

export default config;
