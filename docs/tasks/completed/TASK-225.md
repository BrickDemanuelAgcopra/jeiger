- [x] TASK-225 · 2026-11-04 · AUTH-1 · **Google sign-in finishes in the web (owner, 2026-11-04: "implement the google sign-in feature, deploy right away").** The API (`oauth.controller.ts`, `OauthProviderRegistry`) and the web's start route and buttons (`SocialButtons`) already shipped; the web had **no handler at the redirect URI the registry derives** (`<notification.web_base_url>/auth/oauth/<provider>/callback`), and on prod that path bounced to `/login`. Scope: `apps/web/src/app/(auth)/auth/oauth/[provider]/callback/route.ts` (GET: posts `code`/`state` to `POST /auth/oauth/:provider/callback`, parses `AuthSessionResponseSchema`, `writeSession`, 303 to `/` with a relative `Location`; cancel/missing/unknown/refused → `/login?oauth=<reason>` from the closed `OAUTH_LANDINGS` list), `lib/oauth-landing.ts`, `/auth/oauth` public in `lib/routes.ts`, the refusal sentence on `/login` (`auth.social.refused.*`, en/es), `test/unit/oauth-callback.test.ts`. Files: those plus `messages/en.json`, `messages/es.json`, `app/(auth)/login/page.tsx`. Verification: `pnpm --filter web typecheck` and `lint` clean, prettier clean; unit tests run on CI (owner rule: no suites on this PC).

Part: Part G

## Still needed before the button appears on prod (owner-only)

1. Google Cloud Console → OAuth client (Web application), authorized redirect URI `https://jeiger.com/auth/oauth/google/callback`.
2. `GOOGLE_OAUTH_CLIENT_SECRET` sealed into the api-core secret with the new `seal-app-secrets.sh prod --google-oauth` (a copy of `--canva-secret`; tests in `seal-app-secrets.test.ts`), applied, api-core restarted.
3. `oauth.providers.google` set in Super Admin → Global Settings: `enabled: true`, `clientId: <id>.apps.googleusercontent.com`.
