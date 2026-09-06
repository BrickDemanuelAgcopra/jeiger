// Prettier's own config resolution has no `extends`, so the root config
// re-exports the shared preset in packages/config (ADR-008).
export { default } from './packages/config/prettier/index.js';
