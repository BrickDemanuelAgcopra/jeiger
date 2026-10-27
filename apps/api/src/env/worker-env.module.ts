/**
 * The environment contract for `api-worker` and `notification-worker`.
 *
 * `worker-entrypoint.ts` said this would arrive with the prompt that gives a
 * worker something to configure, and P09 is that prompt: the notification worker
 * reads SMS (Telnyx since TASK-111), SendGrid, Brevo and SMTP credentials, and validating those
 * against `apiEnvSchema` would demand `COLYSEUS_URL` and the four OpenSearch
 * variables of a process that never speaks to either.
 *
 * `workerEnvSchema` is a strict subset of `apiEnvSchema`, so `EnvService` —
 * typed against `ApiEnv` — reads correctly from it: every key a worker asks for
 * is present, and the keys it cannot ask for are the ones it has no code to ask
 * with. That is worth stating because it is why there is one `EnvService` rather
 * than one per deployable; `worker-env.test.ts` asserts the subset relation, so
 * a variable added to `workerEnvSchema` alone would fail there rather than at
 * runtime in a pod.
 *
 * Everything else — `ignoreEnvFile`, `override: false`, `cache` — is
 * `EnvModule`'s reasoning verbatim, and for the same reasons.
 */

import { createEnvValidator, workerEnvSchema } from '@jeiger/config';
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
      validate: createEnvValidator(workerEnvSchema),
    }),
  ],
  providers: [EnvService],
  exports: [EnvService],
})
export class WorkerEnvModule {}
