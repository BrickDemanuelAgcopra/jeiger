/**
 * The environment contract for `indexer`.
 *
 * `indexerEnvSchema` — the four stores and nothing else: "reads the stores,
 * writes OpenSearch, touches no money", as `@jeiger/config` puts it.
 *
 * It is a **narrower** contract than `api-worker`'s, and the two omissions are
 * the point of having a separate one. There is no `authEnv`, because nothing
 * here decrypts a PII column or signs a token — an indexer that demanded a
 * signing key would be `worker-entrypoint.ts`'s "validating the wrong contract"
 * mistake, and the key is a *boot-time* dependency, so the pod would not start
 * without a file it never opens. There is no `mediaEnv` either: this image
 * ships no ffmpeg and drains no media queue.
 *
 * `indexerEnvSchema` is a strict subset of `apiEnvSchema`, so `EnvService` —
 * typed against `ApiEnv` — reads correctly from it; `worker-env.test.ts`
 * asserts that relation for every worker schema, so a variable added to one
 * alone fails there rather than at runtime in a pod.
 *
 * Everything else — `ignoreEnvFile`, `override: false`, `cache` — is
 * `EnvModule`'s reasoning verbatim, and for the same reasons.
 */

import { createEnvValidator, indexerEnvSchema } from '@jeiger/config';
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
      validate: createEnvValidator(indexerEnvSchema),
    }),
  ],
  providers: [EnvService],
  exports: [EnvService],
})
export class IndexerEnvModule {}
