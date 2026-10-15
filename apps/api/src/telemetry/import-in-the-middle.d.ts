/**
 * `import-in-the-middle` 3.5.2 ships `register-hooks.d.ts` next to
 * `register-hooks.mjs`, but it has no `exports` map, so TypeScript's `nodenext`
 * resolution looks for `register-hooks.d.mts`, finds nothing, and a re-export
 * of the extensionless path resolves to nothing either. These three
 * declarations are copied from that file (3.5.2); re-check them when the
 * package is upgraded.
 */
declare module 'import-in-the-middle/register-hooks.mjs' {
  export type RegisterHooksOptions = {
    include?: Array<string | RegExp>;
    exclude?: Array<string | RegExp>;
    disableCjsSourceStripping?: boolean;
  };

  export function register(options?: RegisterHooksOptions): void;

  export function supportsSyncHooks(): boolean;
}
