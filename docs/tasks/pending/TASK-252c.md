- [ ] TASK-252c · feature map §38 · PRD §12 q1481 · **The sign-in logo is never blank** (owner, 2026-12-02: "fix that broken logo on the business signup page"). The animated `JeigerLogo` (web `(auth)` and business `(auth)`, the phone's `BrandHero`) draws the still word at `JEIGER_LOGO_GHOST_OPACITY` under the trace, so the wipe and the first stroke no longer read as an empty space or a "1". **Acceptance:** `@jeiger/ui` and `@jeiger/ui-native` logo tests; CI green; released; on business.jeiger.com/signup the word is visible through a whole loop in a browser.

Part: Part G
