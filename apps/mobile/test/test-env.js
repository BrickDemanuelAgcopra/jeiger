/**
 * The four `EXPO_PUBLIC_*` values, set before any test module loads.
 *
 * `src/lib/env.ts` reads `process.env` at **module scope**, and its header says
 * why: Metro's inlining is a syntactic substitution of
 * `process.env.EXPO_PUBLIC_X`, so the names have to be written out literally
 * exactly once. The consequence for tests is that a `process.env` assignment
 * inside a test file is too late — ES imports are hoisted above it, so the env
 * module has already captured `undefined` and every call fails with "apps/mobile
 * is misconfigured", reported through `NetworkError` as though the network were
 * down.
 *
 * So the values live in a `setupFiles` entry, which Jest runs before the test
 * module is evaluated. Recognisably fake hostnames, so a request that somehow
 * escapes a mock fails loudly rather than reaching something real.
 */

'use strict';

process.env.EXPO_PUBLIC_API_URL = 'http://api.jeiger.test';
process.env.EXPO_PUBLIC_SITE_URL = 'https://jeiger.test';
process.env.EXPO_PUBLIC_COLYSEUS_URL = 'ws://game.jeiger.test';
process.env.EXPO_PUBLIC_CDN_URL = 'http://cdn.jeiger.test';
