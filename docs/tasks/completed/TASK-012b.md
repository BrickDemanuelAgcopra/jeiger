- [x] TASK-012b · 2026-09-07 · RPS-2, RPS-3, RPS-4 · 51 files + lockfile, listed below · unit 309 native / 180 web / 275 contracts, every phase of PDD §9.1 has a story in both packages, purity grep green in both

  **Prompt:** P12b · **Commits:** `f7e169a` the view-state contract, `b859afa` the native game layer, `955988a` web parity, `871a529` ADR-012 §5 + PRD §12 questions 27–29, `3e846a6` the self-review fixes.

  **What shipped**

  - **The contract.** `packages/contracts/src/rps-view-state.ts` — `RpsViewState` (what a surface
    renders) and `RpsClientMessage` (the three things it may emit: `commit`, `reveal`, `emote`),
    plus `RPS_GAME_STATES`, `RPS_CYCLE_PHASES`, `RPS_PHASES` and `RPS_PHASE_GAME_STATE`. This is
    what P58's DTOs and P59's `RpsRoom` schema have to satisfy.
  - **`packages/ui-native/src/game/`** — `MechGlyph`, `ArenaFloor`, `RpsHud`, `RpsArena2D`,
    `RpsChallengeCard`, `RpsResultSheet`, `RpsFallbackNotice`, `RpsHistoryRow`, on top of the
    `CountdownRing` and `RpsHand` from P04c. Plus `useReducedMotion`, the `RpsMessageComposer` seam,
    `src/fixtures/rps.ts` (seventeen states) and `RpsStoryScreen`.
  - **`packages/ui/src/game/`** — the same eight under the same names and props, plus
    `CountdownRing` and `RpsHand`, which the web did not have. Nineteen Storybook stories driven by
    the same fixture set.
  - **The design import** is `ui_kits/rps-mobile` from Claude Design project
    `411fa410-99a3-4930-866b-3f80064b90e5`, read with `ui_kits/rps-flow` (the same nine screens at
    desktop width) and `ui_kits/rps-game` (the corner-bracket HUD).

  **The state mapping** (full table in `packages/ui-native/DESIGN.md` §7)

  | Design screen                  | PDD §9.1 state | `phase`        | Component                           |
  | ------------------------------ | -------------- | -------------- | ----------------------------------- |
  | Play dashboard · challenge row | Created        | `challenge`    | `RpsChallengeCard`                  |
  | Waiting room                   | Created        | `waiting`      | `RpsArena2D` + `RpsHud`             |
  | Cycle pick                     | InProgress     | `commit`       | `RpsArena2D` + `CountdownRing`      |
  | Tap-to-reveal                  | InProgress     | `reveal`       | `RpsArena2D`                        |
  | Round result                   | InProgress     | `cycle_result` | `RpsResultSheet`                    |
  | Forfeit · no pick              | InProgress     | `cycle_result` | `RpsResultSheet` (`forfeit`)        |
  | Forfeit · both no-pick         | InProgress     | `cycle_result` | `RpsResultSheet` (`double_no_pick`) |
  | Match result                   | Finished       | `match_result` | `RpsResultSheet`                    |
  | Forfeit · outage grace         | Fallback       | `fallback`     | `RpsFallbackNotice`                 |
  | History & leaderboard          | —              | terminal       | `RpsHistoryRow`                     |
  | Arena skins                    | —              | —              | `skins.arena`; P102 owns the picker |

  Covered without a screen of their own: the best-of scoreboard (`RpsHud`), opponent
  disconnected/reconnecting (the player status line and the connection badge), and
  cancelled/expired (the dashboard row's "64h left").

  **Decisions worth keeping** (full reasoning in `docs/adr/ADR-012-design-system.md` §5)

  - **The layer renders; it does not decide.** `lastCycleResult` and `finalResult` arrive decided,
    and the winning hand is _identified_ from `outcome` — never by comparing the two picks. There is
    no beats-table anywhere in either folder. `RPS-6` makes picks server-authoritative precisely so
    there is one answer; a client rule is a second one, and the disagreement decides who pays.
  - **`RPS-5`'s 0 % / 100 % is data, not arithmetic.** The sheet reads `finalResult.myPercent` and
    renders it through the same `shareOf` the apportionment table uses, so the two cannot round
    differently. A screen restating "winner 0, loser 100" could show a figure the ledger disagrees
    with, and PDD §8.3 is what actually charges a card.
  - **The clock is the server's, and the package starts none.** `closesAt` is absolute; `now` is a
    prop. A component owning an interval would tick in a backgrounded app and in every unmounted
    test, and a fixture whose deadline moved with the wall clock would snapshot differently on every
    CI run. `RPS_NOW` is fixed at 2026-09-18T20:04:40Z, which is what makes "25:20 left" and "the
    last minute" reproducible stories.
  - **`RpsHud` is an overlay, not a header.** Absolutely positioned, no background,
    `pointerEvents="box-none"` / `pointer-events-none`. That is the whole point: P63 stacks
    `<GLView/>` and then the identical HUD for `rps.render_mode = "3d"`. A HUD that was a header
    would need a second implementation for the 3D mode, and the two would drift.
  - **No crypto crosses the boundary.** A commit is `sha256(pick ‖ nonce)` and the nonce has to
    survive until the reveal — secure storage owned by the app, not a component that unmounts on
    navigation. `RpsMessageComposer` is the seam; `useRpsSender` supplies the "Sealing…" state and
    the guard that makes a double-tap produce one commit rather than two nonces the server cannot
    both hold.
  - **`closesAt` distinguishes the two fallback states.** A grace clock still running means "paused,
    will resume"; a null one means "settled fifty-fifty". One field rather than a second boolean,
    because two ways of saying the same thing can disagree.
  - **Product rules stay props.** `rps.best_of`, `rps.cycle_minutes`, `rps.reminders` and
    `rps.outage_grace_minutes` are all passed in. A component that listed "T-10 · T-1" or assumed
    thirty minutes would be holding a PDD §21 config row.
  - **Four fields the design needs that the machine does not.** `me`, `opponent`, `eventTitle` and
    `stake` are on the view-state because every imported screen renders them, and a component that
    had to look them up would need the network it is forbidden.

  **Where the two platforms deliberately differ**

  | Piece          | Native                                          | Web                                                                                                                             |
  | -------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
  | `ArenaFloor`   | perspective computed, drawn as SVG lines        | the kit's own CSS: repeating gradients under `perspective() rotateX()`, masked — in `styles/tokens.css` beside `.jg-card-scrim` |
  | Pick tiles     | a `Pressable` per hand                          | `<input type="radio">` in a `<fieldset>`, so the browser owns arrow-key roving focus                                            |
  | Reduced motion | `useReducedMotion()` and a `reducedMotion` prop | nothing — the preset zeroes the duration tokens under `prefers-reduced-motion`                                                  |
  | Result sheet   | `Sheet` (a `Modal`)                             | Radix dialog, `side="bottom"`                                                                                                   |

  **The bugs the self-review caught**

  - **`RpsHistoryRow` claimed a role it could not honour.** It was a `View` with `onTouchEnd` and
    `accessibilityRole="button"`: a raw touch handler fires on any lift inside the row, gives no
    pressed state, and does not respond to a screen reader's activation at all. Now a `Pressable`
    when it has an action, with a test that presses it.
  - **The countdown announced "01:00 remaining in the to commit".** `CountdownRing` composed
    `remaining in the {label}`, which reads correctly for the noun phrases it shipped with and badly
    for the design's own verb-phrase caption. An optional `announce` overrides the tail; the arena
    passes "left to commit your pick". This is the primary announcement in a game where money is at
    stake, so it was worth a prop.
  - **A double-tap could have sent two commits.** Caught while writing the test, not after: the
    first version of the guard only blocked while `pending` was true, which a synchronous composer
    never is. `useRpsSender` holds a ref as well, because two taps in one frame both read the state
    as false.

  **Files touched** (51)

  - Contracts: `packages/contracts/src/rps-view-state.ts` (new), `src/index.ts`; test
    `test/rps-view-state.test.ts` (new)
  - Native: `packages/ui-native/src/game/` — `MechGlyph`, `ArenaFloor`, `RpsHud`, `RpsArena2D`,
    `RpsChallengeCard`, `RpsResultSheet`, `RpsFallbackNotice`, `RpsHistoryRow`, `messages.ts` (all
    new), `CountdownRing.tsx`; `src/lib/useReducedMotion.ts` (new); `src/fixtures/rps.ts` (new);
    `src/stories/RpsStoryScreen.tsx`, `src/stories/IosFrame.tsx` (both new); `src/core/Icon.tsx`,
    `src/index.ts`, `package.json`, `tsconfig.json`; tests `test/rps-game.test.tsx`,
    `test/rps-story-screen.test.tsx`, `test/rps-purity.test.ts` (all new)
  - Web: `packages/ui/src/game/` — `mech-glyph`, `arena-floor`, `countdown-ring`, `rps-hand`,
    `rps-hud`, `rps-arena-2d`, `rps-challenge-card`, `rps-result-sheet`, `rps-fallback-notice`,
    `rps-history-row`, `messages.ts` (all new); `src/fixtures/rps.ts`,
    `src/stories/rps.stories.tsx` (both new); `src/components/icon.tsx`, `src/index.ts`,
    `src/styles/tokens.css`, `package.json`; tests `test/rps-game.test.tsx`,
    `test/rps-purity.test.ts` (both new), `test/stories.test.tsx`, `test/tokens.test.ts`,
    `test/__snapshots__/stories.test.tsx.snap`
  - Docs: `docs/adr/ADR-012-design-system.md` (§5 + a consequence), `docs/JEIGER_PRD.md` (§12
    questions 27–29 and their working defaults), `packages/ui-native/DESIGN.md` (§7),
    `packages/ui/DESIGN.md` (§7), `Pending_Tasks.md`

  **Verification**

  ```
  $ pnpm lint            Tasks: 10 successful, 10 total
                         (includes ui-native check-tokens: no literal colours,
                          sizes or storage outside src/theme.ts)
  $ pnpm typecheck       Tasks: 12 successful, 12 total
  $ pnpm test            @jeiger/api        85 files, 1469 tests passed
                         @jeiger/contracts  16 files,  275 tests passed
                         @jeiger/config      3 files,   59 tests passed
                         @jeiger/ui          9 files,  180 tests passed
                         @jeiger/ui-native  10 suites, 309 tests passed
  $ pnpm build           Tasks: 5 successful, 5 total
  $ pnpm --filter @jeiger/ui build-storybook
                         Storybook build completed successfully
  ```

  Acceptance criteria, each against the evidence:

  - **"every state in the inventory has a story in both packages"** — `RPS_FIXTURES` holds seventeen
    states covering all nine `RPS_PHASES`; `rps-story-screen.test.tsx` (native) and
    `rps-game.test.tsx` (web) each fail if a phase is uncovered, and each also asserts that all three
    cycle reasons, both match outcomes, and _both_ fallback states (grace running / applied) are
    renderable. The web has 19 stories, every one snapshotted and axe-audited by `stories.test.tsx`.
  - **"`RpsViewState` schema tests pass"** — `packages/contracts/test/rps-view-state.test.ts`, 29
    tests: the five game states, the phase → state map's completeness, strictness, a refused naive
    timestamp, `bestOf` required rather than defaulted, float money refused, and the three-member
    message union — including that a `commit` carrying a pick is rejected, which is the point of
    commit-reveal.
  - **"no component imports networking or computes winners (grep/lint test)"** —
    `test/rps-purity.test.ts` in both packages reads `src/game/**` and fails on six networking
    patterns, on a hand mapped to a _different_ hand, on a comparison of `myPick` with
    `opponentPick`, on four decider function names, and on `setInterval`/`setTimeout`. It also
    asserts it found the files it is checking, so a rename cannot turn it green by emptying the list.
  - **"`Completed_Tasks.md` lists imported files and the state mapping"** — above.

  **Known limitations, recorded rather than hidden**

  - **Arrow-key movement between the web tiles is the browser's, and jsdom does not implement it.**
    The tiles are real radios in a `<fieldset>`, so the roving focus, the "3 of 3" announcement and
    the tab-stop semantics come from the platform rather than from an ARIA reimplementation — which
    is the better design, but it means the unit test covers Tab and Space and P62's Playwright run
    is where the arrows are exercised for real.
  - **Colour contrast is still unchecked in jsdom**, for the reason P04b recorded: axe computes it
    from resolved styles and jsdom applies no stylesheet. The Storybook a11y addon covers it against
    the compiled CSS, and `build-storybook` is what proves the stories' own classes resolve.
  - **`pnpm format:check` fails on 60 files, none of them touched by this task.** Verified
    pre-existing by checking out `CLAUDE.md` and `apps/api/vitest.config.ts` at `8be9eca` and running
    Prettier on them — both already fail. Every file this task wrote or edited is formatted.
  - **`@types/node` was added to `packages/ui-native`** (26.5.0, exact) so the purity test can read
    its own source. It is a types-only devDependency and reaches no bundle.
  - **A stale `vitest` worker and a `tsc --watch` from the previous session held Windows file locks**
    and made `pnpm install` fail mid-relink, which broke every `jest-expo` suite with "trying to
    require a file outside of the scope of the test code". Killing them and re-running
    `pnpm install --force` restored it. Worth knowing because the symptom names neither cause.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged
    since TASK-001.
