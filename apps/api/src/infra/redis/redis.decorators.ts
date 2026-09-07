/**
 * `@InjectRedis('streams')` — the only supported way to take a Redis connection.
 *
 * Wrapping `@Inject(REDIS_TOKENS[role])` keeps the token symbols an
 * implementation detail of this folder and makes an invalid role a compile
 * error rather than an unresolved-dependency failure at boot.
 */

import { Inject } from '@nestjs/common';

import { REDIS_TOKENS, type RedisRole } from './redis.constants.js';

export function InjectRedis(role: RedisRole): ParameterDecorator {
  return Inject(REDIS_TOKENS[role]);
}
