/**
 * Side-effect CSS imports.
 *
 * Vite resolves `import './storybook.css'` at build time; TypeScript has no
 * concept of it and reports TS2882 without this declaration. Scoped to the
 * Storybook config, which is the only place in this package that imports a
 * stylesheet from TypeScript — components ship classes, never CSS imports.
 */
declare module '*.css';
