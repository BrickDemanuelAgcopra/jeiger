# TASK-117u4 (mobile) — the darker orange and liquid glass on every screen

Owner, 2026-10-21: "Darker orange that sits well with the text. I think it will be good enough. … Roll
this out and implement in all the pages of web and mobile versions."

Captured 2026-10-21 on the `jeiger_detox` emulator (API 36, x86_64) from the embedded-bundle debug APK
(`-DdetoxEmbedBundle=true`, package `com.jeiger.consumer`) built from `feat/task-117u2-mobile` after
merging the darker-orange tokens (`aa158af1`), against the local api-core on :3001 (`adb reverse`).
Theme switched with `adb shell cmd uimode night yes|no`. Local test account `p117u2-glass@example.com`.
Files 01–12 are the same screens, by the same names, as the v3 pass (its folder was removed at TASK-117v).

| File                                      | Screen                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------- |
| `01-login-light.png`                      | Sign in, light — the ember-700 primary plate                               |
| `02-login-dark.png`                       | Sign in, dark                                                              |
| `03-home-dark.png`                        | Home feed, dark                                                            |
| `04-profile-dark.png`                     | You, dark — the link group is a glass panel now                            |
| `04b-profile-buttons-dark.png`            | You scrolled, dark — "Sign out"                                            |
| `05-search-dark.png`                      | Search, dark — the List / Nearby segmented track is glass                  |
| `06-settings-dark.png`                    | Settings, dark — both link groups are glass panels                         |
| `07-settings-light.png`                   | Settings, light                                                            |
| `08-events-dark.png`                      | My events, dark — glass segmented Going / Hosting / Saved / Past           |
| `09-events-light.png`                     | My events, light — "New" and "Create an event" on ember-700                |
| `10-profile-light.png`                    | You, light (scroll position kept from 04b)                                 |
| `11-search-light.png`                     | Search, light                                                              |
| `12-home-light.png`                       | Home feed, light                                                           |
| `13-groups-dark.png`                      | Groups, dark                                                               |
| `14-event-new-dark.png`                   | New event, dark (the account has no event to open)                         |
| `15-messages-dark.png`                    | Messages, dark (no conversations on this account)                          |
| `16-dating-dark.png`                      | Dating, dark — glass section chips; the section sits on the glass scene    |
| `16b-dating-matches-dark.png`             | Dating · Matches, dark — the selected chip inverts                         |
| `16c-dating-matches-light.png`            | Dating · Matches, light                                                    |
| `17-plans-dark.png`                       | Plans, dark — single panels on GlassSurface, the plan row a glass Card     |
| `17b-wallet-dark.png`                     | Wallet, dark — the credit rows are glass Cards                             |
| `18-settings-privacy-dark.png`            | Settings · Privacy, dark — three GlassSurface panels                       |
| `closeup-primary-button-light-signin.png` | the light "Sign in" primary, 2× nearest-neighbour: plate, rim, lens, label |
| `closeup-primary-button-light-create.png` | the light "Create an event" primary, 2× nearest-neighbour                  |
| `contrast.mjs` / `contrast-output.txt`    | label contrast on every composited liquid-glass plate and chip             |

The first device pass found the dating section's content drawn on the navigator's default light card
colour under the dark header (pre-existing, `app/dating/_layout.tsx`); its `Stack` now has a transparent
`contentStyle`, and 16/16b/16c are from the rebuilt APK.

> **TASK-117v (2026-10-21):** `contrast.mjs` now prints `nativeContrastRows` from
> `packages/config/src/glass-contrast.ts` (text on the backdrop, in a `GlassSurface` and a glass `Card`, and
> every label, over on-screen glow peaks and the stacked peaks, exit 1 on a failure), gated in
> `packages/ui-native/test/glass-contrast.test.ts`; `contrast-output.txt` is its output. The table below is
> the TASK-117u4 one — see `../task-117v/README.md`.

`node docs/evidence/task-117u-glass-final-mobile/contrast.mjs` (after `pnpm --filter @jeiger/config
build`) composites ground → (glass panel) → plate → inner light → lens at the top, middle and bottom of
each label's font box:

| Theme | Plate                   | rest, page | rest, panel | pressed, page | pressed, panel | v3 page worst | AA   |
| ----- | ----------------------- | ---------- | ----------- | ------------- | -------------- | ------------- | ---- |
| dark  | primary                 | 5.00       | 5.06        | 7.13          | 7.13           | 5.00          | pass |
| dark  | uv                      | 4.97       | 5.05        | 7.07          | 7.07           | 4.97          | pass |
| dark  | danger                  | 4.59       | 5.26        | 4.59          | 5.26           | 4.59          | pass |
| dark  | neutral (and chip, off) | 11.75      | 15.03       | 16.21         | 16.21          | 11.75         | pass |
| dark  | glass Badge             | 11.18      | 14.40       | —             | —              | 11.18         | pass |
| dark  | chip, on                | 19.13      | 19.13       | 19.13         | 19.13          | —             | pass |
| light | primary                 | 4.84       | 4.81        | 6.29          | 6.29           | 3.44          | pass |
| light | uv                      | 4.56       | 4.55        | 6.27          | 6.27           | 3.26          | pass |
| light | danger                  | 5.00       | 5.00        | 5.00          | 5.00           | 5.00          | pass |
| light | neutral (and chip, off) | 17.27      | 18.47       | 16.39         | 16.39          | 16.39         | pass |
| light | glass Badge             | 17.27      | 18.47       | —             | —              | 17.27         | pass |
| light | chip, on                | 19.53      | 19.53       | 19.53         | 19.53          | —             | pass |

The chip rows are computed at the Button heights (32–56pt), not the chip's own 28/34pt; the "on" chip is
opaque, so its figure is the `foreground-inverse` / `foreground` pair's.

Not shown on the device: the pressed state (held by Jest only); iOS was bundled (`expo export`) but not
run. Seen and not changed here: the product card's price pill is unreadable in the light theme
(`12-home-light.png`, `ProductCard`, already in v3), and the light status-bar icons are light on a light
page.
