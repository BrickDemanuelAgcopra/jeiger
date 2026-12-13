/**
 * The product screen's variant pickers (TASK-294 · `BIZ-12` C, PDD §8.15 C):
 * one row of options per axis ("Color Family", "Size"), the chosen one
 * selected, an option no combination that can be bought goes through drawn
 * disabled. A press moves the selection by `variantSelectionAfter`, so picking
 * Navy while M is sold out in Navy lands on a Navy that can be bought. The
 * screen draws the chosen combination's price, stock and unit price, and Gift
 * this carries its id.
 */

import { Text, View } from 'react-native';
import {
  variantOptionSelectable,
  variantSelectionAfter,
  type ProductVariant,
  type ProductVariantAxes,
} from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

export function VariantPicker({
  axes,
  variants,
  selection,
  onSelect,
}: {
  readonly axes: ProductVariantAxes;
  readonly variants: readonly ProductVariant[];
  readonly selection: readonly (string | null)[];
  readonly onSelect: (next: (string | null)[]) => void;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space[3] }} testID="product-variants">
      {axes.map((axis, axisIndex) => {
        const chosen = selection[axisIndex] ?? null;
        return (
          <View key={axis.name} style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
              {chosen === null ? axis.name : `${axis.name}: ${chosen}`}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
              {axis.options.map((option) => {
                const available = variantOptionSelectable(variants, [], axisIndex, option.value);
                const selected = chosen === option.value;
                return (
                  <Button
                    key={option.value}
                    size="sm"
                    variant={selected ? 'primary' : 'outline'}
                    disabled={!available}
                    accessibilityLabel={available ? option.value : `${option.value}, not available`}
                    onPress={() =>
                      onSelect(variantSelectionAfter(variants, selection, axisIndex, option.value))
                    }
                    testID={`variant-option-${axisIndex}-${option.value}`}
                  >
                    {option.value}
                  </Button>
                );
              })}
            </View>
          </View>
        );
      })}
    </View>
  );
}
