import {
  schemeDefersApportionment,
  type CostShareRow,
  type CostShareScheme,
} from '@jeiger/contracts';
import { Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Icon } from '../core/Icon';
import { formatMoney, shareOf } from '../lib/money';

/** The row and scheme shapes are the wire shapes (PDD §8.3), shared with the web table. */
export type { CostShareRow, CostShareScheme };

export interface CostShareTableProps {
  rows: readonly CostShareRow[];
  /** Event total in minor units — never a float (`lib/money.ts`). */
  totalMinor: number;
  currency: string;
  scheme: CostShareScheme;
  /** Show the ± stepper. Only meaningful for `CUSTOM`. */
  editable?: boolean;
  onChange?: (rows: readonly CostShareRow[]) => void;
  /**
   * Allowed percentages, from `costshare.pct_steps` (PDD §21, default 10…100 in
   * tens). Passed in rather than assumed: the step size is configuration, and a
   * component that hard-coded 10 would be a product rule living in code.
   */
  percentSteps?: readonly number[];
  /**
   * Each row's amount in minor units, when the caller has split the total
   * exactly (`allocateMinor`, the cents the bill uses; TASK-230). Without it a
   * row is `shareOf(totalMinor, percent)`, which can differ by a cent.
   */
  amountsMinor?: readonly number[];
  locale?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const DEFAULT_STEP = 10;

/**
 * The apportionment table (PDD §8.3, feature map §12).
 *
 * ## What changed from the imported kit
 *
 * - **Money is integer.** The kit computed `total * pct / 100` on floats and
 *   printed `toFixed(2)`; both are float money, which CLAUDE.md forbids
 *   outright. It now goes through `shareOf()` / `formatMoney()`.
 * - **The scheme comes from the contract.** `RPS_CHALLENGE` defers
 *   apportionment (PDD §8.3 returns `share_pct: null`), so the table asks
 *   `schemeDefersApportionment()` rather than string-comparing.
 * - **An unbalanced table says so in words**, not only in red: colour is never
 *   the only channel (WCAG 1.4.1), and the message is a live region so the
 *   change is announced as the stepper moves.
 * - **The steppers are named.** The kit labelled them "Increase share" with no
 *   indication of whose, so a screen reader heard the same label six times.
 */
export function CostShareTable({
  rows,
  totalMinor,
  currency,
  scheme,
  editable,
  onChange,
  percentSteps,
  amountsMinor,
  locale,
  style,
  testID,
}: CostShareTableProps) {
  const theme = useTheme();

  const deferred = schemeDefersApportionment(scheme);
  const sum = rows.reduce((total, row) => total + row.percent, 0);
  const balanced = deferred || sum === 100;
  const step = percentSteps?.length
    ? Math.min(...percentSteps.filter((value) => value > 0))
    : DEFAULT_STEP;

  const shareWidth = editable ? theme.space[24] + theme.space[6] : theme.space[14];
  const owesWidth = theme.space[20] + theme.space[2];

  const owes = (row: CostShareRow, index: number): number =>
    amountsMinor?.[index] ?? shareOf(totalMinor, row.percent);

  const adjust = (id: string, delta: number) => {
    onChange?.(
      rows.map((row) =>
        row.id === id ? { ...row, percent: Math.min(100, Math.max(0, row.percent + delta)) } : row,
      ),
    );
  };

  const stepper = (row: CostShareRow, delta: number) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${delta > 0 ? 'Increase' : 'Decrease'} ${row.name}'s share by ${step} percent`}
      accessibilityState={{
        disabled: delta > 0 ? row.percent >= 100 : row.percent <= 0,
      }}
      disabled={delta > 0 ? row.percent >= 100 : row.percent <= 0}
      hitSlop={theme.space[2]}
      onPress={() => adjust(row.id, delta)}
      style={{
        width: theme.space[7],
        height: theme.space[7],
        borderRadius: theme.radius.pill,
        borderWidth: 1,
        borderColor: theme.colors.borderStrong,
        backgroundColor: theme.colors.surfaceSunken,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Icon
        name={delta > 0 ? 'plus' : 'chevron-down'}
        size={theme.space[4] - theme.space[1] / 2}
        color={theme.colors.foreground}
      />
    </Pressable>
  );

  return (
    <View
      testID={testID}
      style={[
        {
          borderRadius: theme.radius.md,
          borderWidth: 1,
          borderColor: theme.colors.border,
          overflow: 'hidden',
          backgroundColor: theme.colors.surface,
        },
        style,
      ]}
    >
      <View
        style={{
          flexDirection: 'row',
          paddingVertical: theme.space[2] + theme.space[1] / 2,
          paddingHorizontal: theme.space[4] - theme.space[1] / 2,
          backgroundColor: theme.colors.surfaceMuted,
        }}
      >
        <Text style={{ ...theme.type.label, color: theme.colors.foregroundSubtle, flex: 1 }}>
          Participant
        </Text>
        <Text
          style={{
            ...theme.type.label,
            color: theme.colors.foregroundSubtle,
            width: shareWidth,
            textAlign: 'right',
          }}
        >
          Share
        </Text>
        <Text
          style={{
            ...theme.type.label,
            color: theme.colors.foregroundSubtle,
            width: owesWidth,
            textAlign: 'right',
          }}
        >
          Owes
        </Text>
      </View>

      {rows.map((row, index) => (
        <View
          key={row.id}
          accessible
          accessibilityLabel={
            deferred
              ? `${row.name}, decided by the game`
              : `${row.name}, ${row.percent} percent, owes ${formatMoney(owes(row, index), currency, locale)}`
          }
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            paddingVertical: theme.space[3],
            paddingHorizontal: theme.space[4] - theme.space[1] / 2,
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            gap: theme.space[3],
          }}
        >
          <View style={{ flex: 1 }}>
            <Text
              numberOfLines={1}
              style={{
                ...theme.type.bodySm,
                fontFamily: theme.fonts.body.semibold,
                color: theme.colors.foreground,
              }}
            >
              {row.name}
            </Text>
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
              {row.role ?? (index === 0 ? 'Organizer' : 'Participant')}
              {row.status ? ` · ${row.status}` : ''}
            </Text>
          </View>

          <View
            style={{
              width: shareWidth,
              flexDirection: 'row',
              justifyContent: 'flex-end',
              alignItems: 'center',
              gap: theme.space[2] - theme.space[1] / 2,
            }}
          >
            {editable && !deferred ? stepper(row, -step) : null}
            <Text
              style={{
                ...theme.type.mono,
                minWidth: theme.space[10],
                textAlign: 'right',
                color: deferred ? theme.colors.foregroundSubtle : theme.colors.foreground,
              }}
            >
              {deferred ? 'RPS' : `${row.percent}%`}
            </Text>
            {editable && !deferred ? stepper(row, step) : null}
          </View>

          <Text
            style={{
              ...theme.type.mono,
              width: owesWidth,
              textAlign: 'right',
              color: deferred ? theme.colors.foregroundSubtle : theme.colors.foreground,
            }}
          >
            {deferred ? 'winner free' : formatMoney(owes(row, index), currency, locale)}
          </Text>
        </View>
      ))}

      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingVertical: theme.space[3],
          paddingHorizontal: theme.space[4] - theme.space[1] / 2,
          borderTopWidth: 1,
          borderTopColor: theme.colors.borderStrong,
          backgroundColor: theme.colors.surfaceMuted,
          gap: theme.space[3],
        }}
      >
        <Text
          style={{
            ...theme.type.bodySm,
            fontFamily: theme.fonts.body.semibold,
            color: theme.colors.foreground,
            flex: 1,
          }}
        >
          Estimated total
        </Text>
        <Text
          style={{
            ...theme.type.mono,
            width: shareWidth,
            textAlign: 'right',
            color: balanced ? theme.colors.success : theme.colors.danger,
          }}
        >
          {deferred ? '—' : `${sum}%`}
        </Text>
        <Text
          style={{
            ...theme.type.price,
            width: owesWidth,
            textAlign: 'right',
            color: theme.colors.foreground,
          }}
        >
          {formatMoney(totalMinor, currency, locale)}
        </Text>
      </View>

      {balanced ? null : (
        <View
          accessibilityLiveRegion="polite"
          style={{
            paddingVertical: theme.space[2] + theme.space[1] / 2,
            paddingHorizontal: theme.space[4] - theme.space[1] / 2,
            backgroundColor: theme.colors.dangerSoft,
          }}
        >
          <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>
            Shares add up to {sum}%. They must total 100% before invitations can be sent.
          </Text>
        </View>
      )}
    </View>
  );
}
