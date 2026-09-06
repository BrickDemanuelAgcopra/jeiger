/**
 * The single Prettier configuration for the repository (ADR-008: Prettier is
 * the only formatter, and oxlint runs with formatting rules off so the two can
 * never disagree).
 *
 * Consumed by the root `prettier.config.js`; a workspace that needs its own
 * file re-exports this one rather than restating the options.
 *
 * @type {import('prettier').Config}
 */
const config = {
  printWidth: 100,
  singleQuote: true,
  semi: true,
  trailingComma: 'all',
  // .gitattributes normalises the working tree to LF, so a CRLF checkout would
  // otherwise fail `pnpm format:check` on Windows.
  endOfLine: 'lf',
  overrides: [
    {
      // The PRD, PDD and feature map are tables and long prose lines; rewrapping
      // them would produce enormous diffs on every edit.
      files: ['*.md'],
      options: { proseWrap: 'preserve' },
    },
  ],
};

export default config;
