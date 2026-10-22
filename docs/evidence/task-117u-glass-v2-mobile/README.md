# TASK-117u2 (mobile) — glass v2 on the phone

Owner, 2026-10-21: "I hardly see any difference between the before and after the floating glass. I want
to see the floating glass outline and also in all the buttons of all pages."

Captured 2026-10-21 on the `jeiger_detox` emulator (API 36, x86_64) from the embedded-bundle debug APK
(`-DdetoxEmbedBundle=true`, package `com.jeiger.consumer`) built from branch `feat/task-117u2-mobile`,
against the local api-core on :3001 (`adb reverse`). Theme switched with `adb shell cmd uimode night
yes|no` (the app follows the system scheme). Local test account: `p117u2-glass@example.com`, created
through `POST /api/v1/auth/register`.

| File                           | Screen                                                                                                |
| ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `01-login-light.png`           | Sign in, light — ember plate + neutral glass button                                                   |
| `02-login-dark.png`            | Sign in, dark                                                                                         |
| `03-home-dark.png`             | Home feed, dark — header with glass IconButton, glass tab bar                                         |
| `04-profile-dark.png`          | You, dark — glass panels and "Finish your profile"                                                    |
| `04b-profile-buttons-dark.png` | You scrolled, dark — "Sign out" glass button                                                          |
| `05-search-dark.png`           | Search, dark — Search (ember), Filters, Voice                                                         |
| `06-settings-dark.png`         | Settings, dark                                                                                        |
| `07-settings-light.png`        | Settings, light                                                                                       |
| `08-events-dark.png`           | My events, dark — New, Your tickets, My donations, calendar arrows, Create an event                   |
| `09-events-light.png`          | My events, light                                                                                      |
| `10-profile-light.png`         | You, light                                                                                            |
| `11-search-light.png`          | Search, light                                                                                         |
| `12-home-light.png`            | Home feed, light                                                                                      |
| `ui-dump-profile-dark.xml`     | uiautomator dump: `screen-header-blur/-fill/-sheen`, `sign-out-blur/-fill/-sheen` exist on the device |
| `v1/`                          | the TASK-117u (v1) shots, for comparison                                                              |
| `contrast.mjs`                 | label contrast on every composited plate                                                              |

`node docs/evidence/task-117u-glass-v2-mobile/contrast.mjs` (after `pnpm --filter @jeiger/config build`)
prints the worst label contrast per plate: dark — primary 5.00, uv 4.97, danger 4.59, neutral 11.75;
light — primary **3.44**, uv **3.26**, danger 5.00, neutral 16.39. The two light accent plates are below
4.5:1; their opaque pairs are already 4.16 and 4.12 (PRD §12 q1234).
