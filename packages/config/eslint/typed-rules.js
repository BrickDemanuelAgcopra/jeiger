/**
 * The one place ESLint is allowed in this repository.
 *
 * ADR-008: oxlint is the linter; typescript-eslint is added **only** for a
 * specific rule oxlint does not implement, never as a blanket second pass.
 * This module is that escape hatch, shaped so the escape stays narrow:
 *
 *   - it takes `tseslint` as an argument, so `@jeiger/config` itself never
 *     depends on ESLint and no workspace pays for it by accident;
 *   - it takes an explicit `files` glob and an explicit `rules` map, so a
 *     workspace has to name the rule and the reason it needs type information;
 *   - it turns off every rule oxlint already covers by enabling only what is
 *     passed in.
 *
 * Usage, in the one workspace that needs it:
 *
 *   // eslint.config.js
 *   import tseslint from 'typescript-eslint';
 *   import { typedRules } from '@jeiger/config/eslint/typed-rules.js';
 *
 *   export default typedRules(tseslint, {
 *     files: ['src/modules/event/**\/*.ts'],
 *     // oxlint has no type-aware exhaustiveness check for the event state
 *     // machine's discriminated union (PDD §8.1).
 *     rules: { '@typescript-eslint/switch-exhaustiveness-check': 'error' },
 *   });
 *
 * @param {{ config: Function; parser: unknown }} tseslint the typescript-eslint package
 * @param {{ files: string[]; rules: Record<string, unknown>; tsconfigRootDir?: string }} options
 */
export function typedRules(tseslint, options) {
  const { files, rules, tsconfigRootDir = process.cwd() } = options;

  if (!Array.isArray(files) || files.length === 0) {
    throw new TypeError('typedRules: pass an explicit `files` glob — this preset is not repo-wide');
  }
  if (!rules || Object.keys(rules).length === 0) {
    throw new TypeError('typedRules: pass the specific type-aware rules you need, and say why');
  }

  return tseslint.config({
    files,
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir },
    },
    // Nothing is inherited: only the rules the caller named are switched on.
    rules,
  });
}
