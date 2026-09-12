/**
 * Client-side gating — CLAUDE.md's *"upgrade prompt vs hide"*.
 *
 * PRD §5.3 is the rule: *"Clients ask `can(user, "event.create.date")`, never
 * `if (plan === "premium")`."* This component is what makes following it the
 * easy path — a screen wraps a control and never sees a plan name, a country or
 * a flag.
 *
 * ## Three outcomes, not two
 *
 * `gateOutcome` in `@jeiger/contracts` splits a denial by whether the user can
 * *do something about it*:
 *
 * - `allow` — render the control.
 * - `upgrade` — render it with a prompt. `plan` and `quota` are the two
 *   reasons a person can act on, and hiding those would make the product's own
 *   paid features invisible.
 * - `hide` — render nothing. `flag`, `geo`, `mode` and `role` are not
 *   actionable, and a *disabled* button with no explanation is worse than
 *   absence: it advertises an unreleased feature, or tells the user their
 *   country is excluded.
 *
 * That third case is why this is a component rather than a boolean. `hide` has
 * to mean the control is not in the tree at all — not `opacity: 0.4` — because
 * a screen reader reads a disabled button and a screenshot leaks a feature name.
 *
 * ## The decision is resolved once, above the control
 *
 * `can.ts`'s client memoises for thirty seconds and coalesces a burst into one
 * request, so twenty gated controls on one screen are one round trip. Screens
 * pass the *outcome* down rather than each control resolving its own key —
 * mounting twenty `<Gate>`s each awaiting its own decision would be twenty
 * renders of a spinner.
 */

import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import type { GateOutcome } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

export interface GateProps {
  /**
   * The resolved outcome, or `undefined` while it is being fetched.
   *
   * `undefined` renders nothing, deliberately: a control that appears and then
   * vanishes is worse than one that appears a moment late, and the most common
   * case by far is `allow`, which would make the flash the *normal* experience.
   */
  outcome: GateOutcome | undefined;
  children: ReactNode;
  /** What an `upgrade` prompt says. The screen writes it; this has no copy of its own. */
  upgradeMessage?: string;
  onUpgrade?: () => void;
  testID?: string;
}

export function Gate({ outcome, children, upgradeMessage, onUpgrade, testID }: GateProps) {
  const theme = useTheme();

  if (outcome === undefined || outcome === 'hide') return null;
  if (outcome === 'allow') return <>{children}</>;

  return (
    <View testID={testID ?? 'upgrade-gate'} style={{ gap: theme.space[2] }}>
      {children}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: theme.space[3],
          padding: theme.space[3],
          borderRadius: theme.radius.card,
          backgroundColor: theme.colors.brandSoft,
        }}
      >
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground, flex: 1 }}>
          {upgradeMessage ?? 'Your plan does not include this yet.'}
        </Text>
        {onUpgrade === undefined ? null : (
          <Button size="sm" onPress={onUpgrade} testID="upgrade">
            See plans
          </Button>
        )}
      </View>
    </View>
  );
}
