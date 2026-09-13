/**
 * Refuses to seed anything that might be production.
 *
 * P41 · TASK-041a. The sibling of `migration-target.guard.ts`, and it exists for
 * a sharper reason than that one does.
 *
 * `db:seed:staging` creates thirty-four accounts whose passwords are derivable
 * by anyone holding `STAGING_SEED_SECRET`, grants one of them every internal
 * permission there is, and writes a `businesses` fixture. Against production that
 * is not a mistake to be recovered from — it is a Super Admin account with a
 * known password.
 *
 * ## `NODE_ENV` is the wrong signal, and this file said otherwise until it was run
 *
 * The obvious guard is "refuse `NODE_ENV=production`", and it is wrong here:
 * `global.nodeEnv` is `production` in **both** environments, because that is what
 * puts Node itself in production mode — React's development warnings off,
 * Express's error pages off. Keyed on it, this guard would have refused the
 * staging seed hook on every release, and the failure would have read as a broken
 * seeder rather than as a guard doing what it was told.
 *
 * The signal that actually distinguishes the two is the chart's own
 * `global.env`, which is `staging` or `prod` and is already what stamps
 * `jeiger.app/env` on every object. `jeiger.seedEnv` passes it as `JEIGER_ENV`.
 *
 * ## Three independent controls, and this file is two of them
 *
 * 1. **`JEIGER_ENV` naming production is refused outright**, with no override.
 * 2. **`STAGING_SEED_ALLOW=true` must be set**, which is an operator stating an
 *    intention — the same shape as `ALLOW_REMOTE_MIGRATIONS`. The chart sets it
 *    on the seed hook and on nothing else, asserted by `helm-chart.test.ts`.
 * 3. The chart **refuses to render the hook at all** for a `prod` release, so
 *    `--set seed.enabled=true` against production is a template error rather
 *    than a Job.
 *
 * A run with no `JEIGER_ENV` at all is allowed if control 2 is satisfied: that is
 * a developer running it by hand against their own database, which is the case
 * this must not make impossible. In-cluster the variable is always present,
 * because the only thing that creates the Job is the template that sets it.
 */

/** Values of `JEIGER_ENV` that mean production. */
const PRODUCTION_ENVIRONMENTS = new Set(['prod', 'production']);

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
  const environment = (env['JEIGER_ENV'] ?? '').trim().toLowerCase();
  if (PRODUCTION_ENVIRONMENTS.has(environment)) {
    throw new StagingSeedRefusedError(
      `JEIGER_ENV is "${environment}". This seed creates a Super Admin account whose password ` +
        'is derivable from STAGING_SEED_SECRET, so there is no override for this one.',
    );
  }

  if ((env['STAGING_SEED_ALLOW'] ?? '').trim() !== 'true') {
    throw new StagingSeedRefusedError(
      'STAGING_SEED_ALLOW is not "true". Set it only against an environment where thirty-four ' +
        'accounts with derivable passwords are acceptable. The Helm seed hook sets it, and the ' +
        'chart renders no seed hook for a prod release.',
    );
  }
}
