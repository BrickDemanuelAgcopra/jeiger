# @jeiger/ui-native

The JEIGER design system for iOS and Android — the native half of what `packages/ui` renders on the
web. Both derive every value from one token source and type their domain shapes against
`@jeiger/contracts` ([ADR-012](../../docs/adr/ADR-012-design-system.md)).

Imported by **P04c · TASK-004c** from `docs/design/Jeiger.zip`. The token derivation, the web→native
mapping table and every correction made to the imported kit are in [`DESIGN.md`](./DESIGN.md).

**Scope:** presentation and accessibility. A component never decides whether the user _may_ do
something — that is the `can()` Decision from `@jeiger/contracts`, resolved by the caller.

## Setup

```tsx
import { useFonts } from 'expo-font';
import { Sora_400Regular /* … */ } from '@expo-google-fonts/sora';
import { ThemeProvider, REQUIRED_FONTS } from '@jeiger/ui-native';

export default function App() {
  const [ready] = useFonts({ Sora_400Regular /* … */ });
  if (!ready) return null;
  // `system` by default — the same behaviour the web has with no `data-theme`.
  return (
    <ThemeProvider>
      <RootNavigator />
    </ThemeProvider>
  );
}
```

`REQUIRED_FONTS` lists exactly the faces the type roles reference. Loading a subset is the most common
way a native design system looks subtly wrong: a missing family falls back to the system face in
silence.

Inside a component, `useTheme()` gives `colors`, `type`, `space`, `radius`, `control`, `shadows`,
`motion`, `masonry` and `palette`. `useThemeScheme()` gives the preference and its setter, for an
in-app toggle.

## Components

| Group    | Components                                                      |
| -------- | --------------------------------------------------------------- |
| Core     | `Icon` `Wordmark` `Button` `IconButton` `Badge` `Tag` `Avatar`  |
| Forms    | `Input` `Select` `Checkbox` `Radio` `Switch` `Tabs`             |
| Overlay  | `Sheet` `Toast`                                                 |
| Commerce | `Card` `ProductCard` `MasonryFeed` `CostShareTable`             |
| Game     | `CountdownRing` `RpsHand` — the `rps.render_mode="2d"` fallback |

`ProductCard`, `MasonryFeed` and `CostShareTable` take the wire shapes from `@jeiger/contracts`, so a
feed card and an apportionment row mean the same thing here, on the web and at the API.

## Entry points

| Import                      | Contents                                                              |
| --------------------------- | --------------------------------------------------------------------- |
| `@jeiger/ui-native`         | every component, the theme, the money helpers                         |
| `@jeiger/ui-native/theme`   | the theme alone, for a module that must not pull in React             |
| `@jeiger/ui-native/stories` | `StoryScreen` — the browsable gallery. **Not for production routes.** |

## The story screen

`StoryScreen` is the kit's `ExampleApp` turned into a component: a scrollable gallery of every
component in both themes. **P34 mounts it under a dev route.**

```tsx
// apps/mobile/app/(dev)/design-system.tsx
import { StoryScreen } from '@jeiger/ui-native/stories';
export default StoryScreen;
```

Not Storybook: `@storybook/react-native` needs a host app to render in, which does not exist until
P34, plus a Metro config and a generated story index — and it cannot run in CI without a simulator. A
plain component renders on a device _and_ under React Native Testing Library, which is how every
section is covered by `test/story-screen.test.tsx`.

## Scripts

| Script                                      | What it does                                                   |
| ------------------------------------------- | -------------------------------------------------------------- |
| `pnpm --filter @jeiger/ui-native typecheck` | `tsc --noEmit` over source and tests                           |
| `pnpm --filter @jeiger/ui-native lint`      | oxlint with the a11y rule set, then `scripts/check-tokens.mjs` |
| `pnpm --filter @jeiger/ui-native test`      | Jest + React Native Testing Library                            |

`scripts/check-tokens.mjs` is the rule oxlint cannot express: no literal colour, font property or
magic spacing outside `src/theme.ts`, and no `AsyncStorage` anywhere in the package.

The package ships TypeScript source and has no `build` — the consuming Expo app's Metro pipeline
compiles it, which is also what lets a token change reach the app without a rebuild step.
