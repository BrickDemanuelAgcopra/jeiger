# TASK-117u3 (mobile) — liquid glass on the phone

Owner, 2026-10-21: "Can you do liquid glass without distorting the text and make them jibe with the
overall theme?"

Captured 2026-10-21 on the `jeiger_detox` emulator (API 36, x86_64) from the embedded-bundle debug APK
(`-DdetoxEmbedBundle=true`, package `com.jeiger.consumer`) built from branch `feat/task-117u2-mobile`
after merging the v3 tokens (`ef21a3d7`), against the local api-core on :3001 (`adb reverse`). Theme
switched with `adb shell cmd uimode night yes|no`. Local test account: `p117u2-glass@example.com`. The
same 13 screens as `../task-117u-glass-v2-mobile/`, by the same names, for side-by-side comparison.

| File                                  | Screen                                                                        |
| ------------------------------------- | ----------------------------------------------------------------------------- |
| `01-login-light.png`                  | Sign in, light — ember plate with the lens across its top, neutral glass pill |
| `02-login-dark.png`                   | Sign in, dark                                                                 |
| `03-home-dark.png`                    | Home feed, dark — header with glass IconButton, glass tab bar                 |
| `04-profile-dark.png`                 | You, dark — glass panels and "Finish your profile"                            |
| `04b-profile-buttons-dark.png`        | You scrolled, dark — "Sign out"                                               |
| `05-search-dark.png`                  | Search, dark — Search (ember), Filters, Voice                                 |
| `06-settings-dark.png`                | Settings, dark                                                                |
| `07-settings-light.png`               | Settings, light                                                               |
| `08-events-dark.png`                  | My events, dark                                                               |
| `09-events-light.png`                 | My events, light                                                              |
| `10-profile-light.png`                | You, light                                                                    |
| `11-search-light.png`                 | Search, light                                                                 |
| `12-home-light.png`                   | Home feed, light                                                              |
| `closeup-primary-button-{dark,light}` | the "Sign in" primary, 2× nearest-neighbour: rim, lens, crisp label           |
| `closeup-panel-corner-{dark,light}`   | the header panel's top-left corner, 2× nearest-neighbour                      |
| `contrast.mjs`                        | label contrast on every composited liquid-glass plate                         |

`node docs/evidence/task-117u-glass-v3-mobile/contrast.mjs` (after `pnpm --filter @jeiger/config
build`) composites ground → (glass panel) → plate → inner light → lens at the top, middle and bottom
of each label's font box, resting and pressed:

| Theme | Plate       | v3 worst (page) | v3 worst (in a panel) | v2 worst | AA       |
| ----- | ----------- | --------------- | --------------------- | -------- | -------- |
| dark  | primary     | 5.00            | 5.06                  | 5.00     | pass     |
| dark  | uv          | 4.97            | 5.05                  | 4.97     | pass     |
| dark  | danger      | 4.59            | 5.26                  | 4.59     | pass     |
| dark  | neutral     | 11.75           | 15.03                 | 11.75    | pass     |
| dark  | glass Badge | 11.18           | 14.40                 | —        | pass     |
| light | primary     | 3.44            | 3.44                  | 3.44     | **fail** |
| light | uv          | 3.26            | 3.25                  | 3.26     | **fail** |
| light | danger      | 5.00            | 5.00                  | 5.00     | pass     |
| light | neutral     | 16.39           | 16.39                 | 16.39    | pass     |
| light | glass Badge | 17.27           | 18.47                 | —        | pass     |

The two light accent plates stay below 4.5:1 (PRD §12 q1234, the shipped orange; not changed). The
light uv 3.25 is the plate itself inside a glass panel (no lens or inner light reaches the label);
v2 did not compute that placement.

Not shown on the device: the pressed state (rim brightening, lens crossfade) — it is held by Jest
(`usePressScale`, the `-rim-pressed` layer) only; iOS was bundled (`expo export`) but not run.
Seen in `12-home-light.png` and already present in v2: the product card's price pill draws `bone`
text on the light `glass` colour and is unreadable in the light theme (`ProductCard`, not touched here).
