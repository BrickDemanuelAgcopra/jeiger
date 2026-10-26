- [x] TASK-179 · 2026-10-25 · EVT-13 · PRD §12 q1267, q1288 (new) · **The link-preview image is rendered once per cover** — the #146 review's follow-up, before `event_link_previews` is on anywhere: the `@Public()` `GET /events/:eventId/preview-image` decoded a cover of up to 15 MB twice with `sharp` on every request.

## Docs (first)

- Feature map EVT-13 row (TASK-179 named), `docs/JEIGER_PRD.md` §12 **q1288** (the cache, why not a throttle), `docs/JEIGER_PDD.md` §8.13 link-previews paragraph. `docs/tasks/pending/TASK-179.md` deleted (this file already held the ID; #159's layout).

## Code

- `event.constants.ts`: `PREVIEW_IMAGE_CACHE_PREFIX` (`event:preview:v1`), `PREVIEW_IMAGE_CACHE_SECONDS` (86,400).
- `EventPreviewImageService` (`event/preview/`): Redis `cache` role (`RedisKeyValue`, the PNG as base64) under `event:preview:v1:<eventId>:<coverMediaId>`. **Every gate is still asked first, on every request** (flag, `loadVisible(null)`, published and not a Date Event, the cover approved, public and not sensitive); only then the cache, so a picture is never served from it once any gate closes. A new cover is a new key (the invalidation); the old one expires. Concurrent misses for one key in one process share one render. A Redis read or write error is a miss — drawn, not kept — never a refusal. Nothing is kept when there is nothing to draw. No migration, no config key, no new route.

## Verification

- **Acceptance is the PR's CI run** (tests run on the CI machines, not the owner's PC — owner, 2026-10-25); its run id is in the PR and the operator's verdict, not in this file. Locally after rebuilding on main `84626a51` and merging main `a25b937c`: `pnpm lint`, `pnpm typecheck`, `pnpm format:check` only.

### Earlier local runs (2026-10-25 ~01:20Z, before the CI-only rule; on the old TASK-170 base)

- Unit `event-preview-image.test.ts` **19/19** (+9): a second request does not decode and returns the same bytes, under the event + cover key with a day's TTL; a new cover draws again under its own key; the flag going off, the event no longer visible, the cover sensitive, or no longer public → nothing, though the cache holds a picture (4 cases); two concurrent misses → one render; Redis down → drawn each time, not refused; nothing kept when nothing is drawn. **Mutation-checked:** the cache read removed → 1 red; the cover dropped from the key → 2 red.
- Integration `event-preview-cache.integration.test.ts` **1/1** on a real Redis with real `sharp`: the PNG round-trips byte for byte, TTL within a day, and a **second service instance** (another replica) serves it without reading the cover. **Mutation-checked:** the cache read removed → red.
- Event unit 36 files / 624.
- Playwright: no new spec. The route's answer is unchanged (`meetup-create-e2e.spec.ts` already asserts `image/png` from `/api/events/:id/preview-image`), and the cached branch needs an approved cover, which needs `api-worker` — the unit and integration tests carry it.
