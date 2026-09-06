/**
 * The environment contract for `api-core`, validated once at boot.
 *
 * The schema itself lives in `@jeiger/config` (`apiEnvSchema`) alongside every
 * other deployable's, so a variable this service reads but never declares is
 * visible in review. This module only wires it into Nest.
 *
 * **Precedence.** `@nestjs/config` 12 merges the `.env` file and `process.env`
 * as `options.override ? { ...process.env, ...file } : { ...file, ...process.env }`
 * (see `config.module.js#forRoot`). `override` is set to `false` *explicitly*
 * rather than left to its default, because the difference is exactly the
 * CLAUDE.md rule "never set defaults that mask env overrides": with `override`
 * on, a stale `.env` sitting in a container image would beat the value the
 * deployment actually set.
 *
 * The `validate` hook returns the zod-parsed object, and `ConfigService#get`
 * consults that before `process.env` — so `PORT` arrives as a number and
 * `CORS_ALLOWED_ORIGINS` as a string array, and nothing downstream re-parses.
 */

import { apiEnvSchema, createEnvValidator } from '@jeiger/config';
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
      // Throws EnvValidationError naming every missing and every invalid key at
      // once, so a deployment loop does not reveal one variable per restart.
      validate: createEnvValidator(apiEnvSchema),
    }),
  ],
  providers: [EnvService],
  exports: [EnvService],
})
export class EnvModule {}
