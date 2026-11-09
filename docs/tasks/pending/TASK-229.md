- [ ] TASK-229 · HOME-4 · PRD §12 q1292 · feature map §1 (masonry card menu) · **`feed.spec.ts` "like is the viewer's own state, across reloads" fails in WebKit on CI** (owner, 2026-11-08).
  - **Seen:** CI run `42502901342` (commit `cf671197`), job `Playwright (web 1/2, webkit)`. `apps/web/e2e/feed.spec.ts:139` failed on all three attempts at line 160: after the **second** `page.reload()`, `openMenu()` (`feed.spec.ts:133`) clicks the card's **More actions** button, and the click times out at 30 s. The button was found (`title="More actions for Cedar hand plane p29feed"`, `aria-expanded="false"`), so the button exists but Playwright never sees it stable or reachable for a click. The same test passed in run `42479711558` (commit `eb6b40e9`), and the commits between touched no feed or card-menu code (`a51bda9c` changed `apps/web/src/lib/participant-form.ts` only, `cf671197` changed tests only).
  - **Scope:**
    - Reproduce on WebKit, locally or from the CI trace (artifact of the run above). Find what holds the button: masonry reflow after the reload, the "Like removed." live region or toast overlapping it, an in-flow `backdrop-filter` (ADR-012 §6: in-flow blur stops Linux WebKit producing frames), or the menu from the previous step still open.
    - Fix the cause in the app if it is the app. If it is only the spec, fix the spec: wait for the state that makes the button clickable, never a sleep or `force: true`.
  - **Acceptance:** the test passes on Chromium and WebKit on CI in two consecutive runs. The cause is written in the completion record, with the trace frame or log line that shows it.
  - **Out of scope:** `apps/admin/e2e/enterprise-ads.spec.ts:110`, which failed in WebKit in the same run and gets its own task if it fails again.

Part: Part G
