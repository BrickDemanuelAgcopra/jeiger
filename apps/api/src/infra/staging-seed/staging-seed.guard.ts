/**
 * Refuses to seed anything that might be production.
 *
 * P41 · TASK-041a. The sibling of `migration-target.guard.ts`, and it exists for
 * a sharper reason than that one does.
 *
 * `db:seed:staging` creates thirty-four accounts whose passwords are derivable
 * by anyone holding `STAGING_SEED_SECRET`, grants one of them every internal
 * permission there is, and writes a `businesses` fixture. Against production
 * that is not a mistake to be recovered from — it is a Super Admin account with
 * a known password, and it is why this refuses twice.
 *
 * ## Two independent refusals, not one
 *
 * 1. **`NODE_ENV=production` is refused outright**, with no override. Every
 *    production deployable sets it (`values.yaml`: `global.nodeEnv`), so the
 *    only way to reach this code there is a deliberate lie about the
 *    environment.
 * 2. **`STAGING_SEED_ALLOW=true` must be set**, which is the operator stating an
 *    intention — the same shape as `ALLOW_REMOTE_MIGRATIONS`. The chart sets it
 *    on the seed hook Job and on nothing else, and `values-prod.yaml` does not
 *    render that Job at all.
 *
 * Belt and braces on purpose: `seed.enabled=true` is one `--set` away from being
 * passed to the wrong environment, and a values file is not a control.
 */

/** `NODE_ENV` values this refuses without an override. */
const REFUSED_NODE_ENV = new Set(['production']);

export class StagingSeedRefusedError extends Error {
  constructor(reason: string) {
    super(`Refusing to run the staging seed: ${reason}`);
    this.name = 'StagingSeedRefusedError';
  }
}

/**
 * @throws {StagingSeedRefusedError} when the target is, or might be, production.
 */
export function assertStagingSeedAllowed(env: NodeJS.ProcessEnv): void {
  const nodeEnv = (env['NODE_ENV'] ?? '').trim().toLowerCase();
  if (REFUSED_NODE_ENV.has(nodeEnv)) {
    throw new StagingSeedRefusedError(
      `NODE_ENV is "${nodeEnv}". This seed creates a Super Admin account whose password is ` +
        'derivable from STAGING_SEED_SECRET, so there is no override for this one.',
    );
  }

  if ((env['STAGING_SEED_ALLOW'] ?? '').trim() !== 'true') {
    throw new StagingSeedRefusedError(
      'STAGING_SEED_ALLOW is not "true". Set it only against an environment where thirty-four ' +
        'accounts with derivable passwords are acceptable. The Helm seed hook sets it; ' +
        'values-prod.yaml renders no seed hook.',
    );
  }
}
