/**
 * The environment contract for `api-core`, validated once at boot.
 *
 * The schema itself lives in `@jeiger/config` (`apiEnvSchema`) alongside every
 * other deployable's, so a variable this service reads but never declares is
 * visible in review. This module only wires it into Nest.
 *
 * **Precedence.** `@nestjs/config` 12 merges the `.env` file and `process.env`
 * as `options.override ? { ...process.env, ...file } : { ...file, ...process.env }`
 * (see `config.module.js#forRoot`). Both halves of that are settled here:
 * `ignoreEnvFile` means there is no file half at all, and `override: false` is
 * still set explicitly so that if the file is ever re-enabled it cannot beat
 * the value a deployment set — the CLAUDE.md rule "never set defaults that mask
 * env overrides".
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
      // `process.env` is the single source. A `.env` file is a development
      // affordance and it is already loaded — by `node --env-file-if-exists=.env`
      // in the `dev` and `start` scripts, and by the test setup files. Letting
      // `@nestjs/config` read it *again* means a value can arrive by two routes,
      // and the routes disagree: a key deleted from `process.env` (which is how
      // the integration suite points the app at its Testcontainers stores) came
      // back from the file and pointed the database at a TLS certificate that
      // does not belong to it. One route, no surprises.
      ignoreEnvFile: true,
      // Throws EnvValidationError naming every missing and every invalid key at
      // once, so a deployment loop does not reveal one variable per restart.
      validate: createEnvValidator(apiEnvSchema),
    }),
  ],
  providers: [EnvService],
  exports: [EnvService],
})
export class EnvModule {}
