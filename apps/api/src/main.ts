/**
 * `api-core` entry point (PDD §16).
 *
 * `reflect-metadata` is imported first and on its own line: ES modules evaluate
 * their dependencies in source order, so this guarantees the metadata polyfill
 * is in place before any decorated class in the graph below is evaluated.
 *
 * OpenTelemetry is *not* started here. It is preloaded with
 * `node --import ./dist/telemetry/otel.js`, because instrumentation has to
 * patch `http` and `express` before this file imports them.
 */

import 'reflect-metadata';

import { createApp } from './bootstrap.js';
import { EnvService } from './env/env.service.js';

const app = await createApp();

await app.listen(app.get(EnvService).get('PORT'), '0.0.0.0');
