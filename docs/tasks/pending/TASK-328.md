- [ ] TASK-328 · PAGE-2 · **Phase 3: the upgraded profile on the phone.** Logo, call to action, slideshow, highlights, portfolio and the licence badge on the phone's listing screen. After TASK-327. Needs an app build.
- **Acceptance:**
  - Each element shows on the phone for a listing that holds it and is absent for one that does not.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the phone reads the same public listing the web does and draws what it carries (`profileUpgradesOf`): logo, photo slideshow, highlights, meet the owner, and the Verified licence badge with its details. **Not built yet, so this task stays open:** the custom call-to-action button, the portfolio albums, and the slideshow's video (the phone has no video player dependency). Needs an app build to be seen.

Part: Part K

**State (2026-12-29):** the logo, highlights, slideshow pictures and licence badge are on the phone's listing screen; released in v0.7.139 (commit 4e062561; full CI run 52458430770 green; deploy run 52461867713, smoke 29 of 29). They reach people with the next app build. Still open: the call-to-action button, the portfolio and the slideshow video on the phone, and a walk on a device.

**State (2026-12-29, later):** the three open pieces are built and pushed (commit 8184909e); not closed.

- Call to action: one of the listing screen's own buttons, reworded, drawn first and as the primary
  button (`resolveCustomCta`, the web's rule). A stored action the phone's row does not have (Save,
  Check in, Create event, View products) is not promoted there.
- Portfolio: a screen at `/biz/<slug>/portfolio`, offered from the listing when an album is published,
  with each album's cost range, the time it took and which photo is before and which after.
- Slideshow video: a tile with a Play button. Nothing loads until it is pressed; then it plays in a
  WebView page the app writes, with the platform's controls, muted, no script and no navigation. The app
  still carries no video player.
- Not yet checked: on a phone. **That a video actually plays is unproven** — Jest stands in for the
  WebView — so a device has to show it on both Android and iOS. Needs the next app build.
- Evidence for the phone screens: commits 8184909e and 77d4db10; full CI run 52562375399 green on 77d4db10 (50 jobs; the phone's Jest suite is "Unit tests (native)"). Run 52550969324 on 8184909e was red on one test only, the solid-fill list, which 77d4db10 corrected.
