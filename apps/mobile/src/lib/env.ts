/**
 * The environment, parsed once against `mobileEnvSchema` from `@jeiger/config`.
 *
 * The only module in this app that touches `process.env`, enforced by
 * `scripts/check-native-rules.mjs`. Three reasons, and the third is the one
 * that bites:
 *
 * 1. **One shape.** The same `mobileEnvSchema` `apps/web` and `apps/api` are
 *    validated against, so a missing origin is one error naming the variable
 *    rather than an `undefined` concatenated into a URL.
 * 2. **One place to look.** `.env.example` and this file are the whole
 *    contract.
 * 3. **Metro inlines `EXPO_PUBLIC_*` and nothing else.** `process.env.FOO` in a
 *    component is replaced with the literal value at build time *if* the name
 *    starts with `EXPO_PUBLIC_`, and left as a lookup against an empty object
 *    otherwise. So a variable read by any other name works in development —
 *    where the Metro server has a real `process.env` — and is `undefined` in a
 *    release build. Keeping every read here means that failure cannot hide in a
 *    screen.
 *
 * ## Nothing secret is here, by construction
 *
 * Everything in this file ends up in the shipped bundle, which anyone can
 * unzip. Tokens live in `expo-secure-store` (`session/secure-store.ts`), and
 * the FCM and APNs credentials belong to `apps/api` — the app registers the
 * token the OS hands it and never signs anything.
 */

import Constants from 'expo-constants';
import { mobileEnvSchema, type MobileEnv } from '@jeiger/config/env.schema';

/**
 * Read at module scope rather than inside the function.
 *
 * Metro's inlining is a *syntactic* substitution of `process.env.EXPO_PUBLIC_X`
 * — it cannot rewrite a dynamic `process.env[name]`, so the names have to be
 * written out literally exactly once. This object is that place.
 */
const RAW = {
  NODE_ENV: process.env.NODE_ENV,
  EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL,
  EXPO_PUBLIC_SITE_URL: process.env.EXPO_PUBLIC_SITE_URL,
  EXPO_PUBLIC_COLYSEUS_URL: process.env.EXPO_PUBLIC_COLYSEUS_URL,
  EXPO_PUBLIC_CDN_URL: process.env.EXPO_PUBLIC_CDN_URL,
  EXPO_PUBLIC_E2E: process.env.EXPO_PUBLIC_E2E,
  EXPO_PUBLIC_BRAND: process.env.EXPO_PUBLIC_BRAND,
} as const;

let parsed: MobileEnv | undefined;

/**
 * The validated environment.
 *
 * @throws with the offending variable names — never their values — when a
 * required origin is missing or malformed. Thrown at the first read rather than
 * at import, so a test can supply its own without the module failing to load.
 */
export function env(): MobileEnv {
  if (parsed !== undefined) return parsed;

  const result = mobileEnvSchema.safeParse(RAW);
  if (!result.success) {
    const fields = result.error.issues
      .map((issue) => issue.path.join('.'))
      .filter((name, index, all) => all.indexOf(name) === index)
      .join(', ');
    throw new Error(`apps/mobile is misconfigured; check these variables: ${fields}`);
  }

  parsed = result.data;
  return parsed;
}

/**
 * The API's versioned base — `http://localhost:3001/api/v1` locally.
 *
 * The `/api/v1` is appended here rather than written into every call site, and
 * rather than into the environment variable, for the reason `apps/web`'s
 * `apiBaseUrl` gives: URI versioning (CLAUDE.md, Backend) means the prefix is
 * the API's own shape, not a deployment's, so a staging URL and a production URL
 * differ only in origin.
 */
export function apiBaseUrl(): string {
  return `${env().EXPO_PUBLIC_API_URL.replace(/\/+$/u, '')}/api/v1`;
}

/** `https://jeiger.com` — the universal-link origin, and what a share sheet sends. */
export function siteBaseUrl(): string {
  return env().EXPO_PUBLIC_SITE_URL.replace(/\/+$/u, '');
}

/** The Colyseus room server (`RPS-2`; the client itself is P63's). */
export function gameBaseUrl(): string {
  return env().EXPO_PUBLIC_COLYSEUS_URL.replace(/\/+$/u, '');
}

/**
 * Which deployment this build talks to, from `app.config.ts`'s `extra`.
 *
 * Read through `expo-constants` rather than from an environment variable,
 * because it is a property of the *build* — EAS sets `JEIGER_PROFILE` while
 * evaluating the config, and the value is then baked into the manifest. A
 * screen showing "staging" has to be reading what was built, not what the
 * runtime happens to have.
 */
export function buildProfile(): 'development' | 'staging' | 'production' {
  const value = Constants.expoConfig?.extra?.['profile'];
  // TASK-226: a `preview` build is an internal install of the production
  // deployment, so it reports the deployment, not the build profile.
  if (value === 'preview') return 'production';
  return value === 'production' || value === 'staging' ? value : 'development';
}

/** The app version a device registration reports, for tracing a bad release. */
export function appVersion(): string {
  return Constants.expoConfig?.version ?? '0.0.0';
}

/** Whether this bundle was served for a Detox run (`EXPO_PUBLIC_E2E=1`, P73). */
export function isEndToEndRun(): boolean {
  return env().EXPO_PUBLIC_E2E === '1';
}

/**
 * The white-label brand this build is for (TASK-107h · `MON-4`), or `null` in
 * JEIGER's own app — `EXPO_PUBLIC_BRAND`, baked into the bundle by the EAS
 * profile that builds it.
 *
 * Sent as `x-jeiger-brand` on every API call (`api/http.ts`' `storefrontHeaders`):
 * a phone reaches the API under the API's own hostname, so unlike the web it
 * has no brand domain to forward, and the header is the one way the API learns
 * which storefront it is answering (ADR-011 §2). A storefront, not a
 * credential (PRD §12 q1171) — and a session made here is bound to the brand,
 * so this build cannot sign in a core account (ADR-170 §2).
 */
export function buildBrand(): string | null {
  return env().EXPO_PUBLIC_BRAND ?? null;
}

/** The public media CDN's base — the one origin an operator's logo is drawn from. */
export function cdnBaseUrl(): string {
  return env().EXPO_PUBLIC_CDN_URL;
}
