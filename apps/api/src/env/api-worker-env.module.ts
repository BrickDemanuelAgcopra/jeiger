/**
 * The environment contract for `api-worker`.
 *
 * `workerEnvSchema` plus two groups, and both additions are the P12 jobs
 * (`AUTH-6`):
 *
 *  - **`authEnv`** — a GDPR export contains the subject's own address and
 *    number, so the job has to *decrypt* the `users` PII columns.
 *    `PII_ENCRYPTION_KEY_PATH` is what makes that possible, and `KeyMaterial`
 *    reads the Ed25519 pair alongside it at boot.
 *  - **`opensearchEnv`** — PDD §15's erasure is "across Postgres, Cassandra,
 *    search and object store", and a worker that cannot reach the search
 *    cluster cannot finish the fourth of those.
 *
 * `notification-worker` keeps `workerEnvSchema` untouched: it indexes nothing
 * and decrypts nothing, and demanding a signing key of it would be exactly the
 * "validating the wrong contract" mistake `worker-entrypoint.ts` warned about.
 *
 * `apiWorkerEnvSchema` is a strict subset of `apiEnvSchema`, so `EnvService` —
 * typed against `ApiEnv` — reads correctly from it; `worker-env.test.ts`
 * asserts that relation for both worker schemas, so a variable added to one
 * alone fails there rather than at runtime in a pod.
 *
 * Everything else — `ignoreEnvFile`, `override: false`, `cache` — is
 * `EnvModule`'s reasoning verbatim, and for the same reasons.
 */

import { apiWorkerEnvSchema, createEnvValidator } from '@jeiger/config';
import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { EnvService } from './env.service.js';

@Global()
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      override: false,
      ignoreEnvFile: true,
      validate: createEnvValidator(apiWorkerEnvSchema),
    }),
  ],
  providers: [EnvService],
  exports: [EnvService],
})
export class ApiWorkerEnvModule {}
