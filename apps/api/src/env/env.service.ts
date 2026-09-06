/**
 * Typed access to the validated environment.
 *
 * Everything else in `apps/api` reads configuration through this, never through
 * `process.env` and never through `ConfigService.get<string>('SOME_KEY')`: the
 * key is checked against `ApiEnv` at compile time and the value comes back with
 * the type `apiEnvSchema` produced, so `PORT` is a `number` and
 * `CORS_ALLOWED_ORIGINS` a `string[]` without a cast at the call site.
 *
 * Product rules (`rps.best_of`, `costshare.pct_steps`, … PDD §21) are NOT here.
 * They live in the `config` table and are served by the `config` module.
 */

import type { ApiEnv } from '@jeiger/config';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class EnvService {
  constructor(private readonly config: ConfigService<ApiEnv, true>) {}

  /**
   * Read a validated environment value.
   *
   * Throws if the key is absent, which after boot validation can only mean the
   * key is optional in the schema — use {@link optional} for those.
   */
  get<Key extends keyof ApiEnv>(key: Key): ApiEnv[Key] {
    return this.config.getOrThrow(key, { infer: true }) as ApiEnv[Key];
  }

  /** Read a value the schema marks optional; `undefined` when it is unset. */
  optional<Key extends keyof ApiEnv>(key: Key): ApiEnv[Key] | undefined {
    return this.config.get(key, { infer: true }) as ApiEnv[Key] | undefined;
  }

  /** True in `NODE_ENV=production`. Swagger and pretty logs are gated on this. */
  get isProduction(): boolean {
    return this.get('NODE_ENV') === 'production';
  }
}
