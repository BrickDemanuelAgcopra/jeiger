- [ ] TASK-328 · PAGE-2 · **Phase 3: the upgraded profile on the phone.** Logo, call to action, slideshow, highlights, portfolio and the licence badge on the phone's listing screen. After TASK-327. Needs an app build.
- **Acceptance:**
  - Each element shows on the phone for a listing that holds it and is absent for one that does not.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the phone reads the same public listing the web does and draws what it carries (`profileUpgradesOf`): logo, photo slideshow, highlights, meet the owner, and the Verified licence badge with its details. **Not built yet, so this task stays open:** the custom call-to-action button, the portfolio albums, and the slideshow's video (the phone has no video player dependency). Needs an app build to be seen.

Part: Part K
