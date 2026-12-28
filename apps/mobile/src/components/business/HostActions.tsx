/**
 * What may be done to one booking or party (TASK-311 · `RST-1`): a button each,
 * and a second press for the ones that end it. The caller passes only what the
 * API would accept; an act that stops being offered takes its question with it.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import { Button, useTheme } from '@jeiger/ui-native';

import type { HostAction } from '@/lib/business/booking-copy';

export function HostActions<Name extends string>({
  offered,
  actions,
  about,
  busy,
  disabled,
  onAct,
  testID,
}: {
  readonly offered: readonly Name[];
  readonly actions: Readonly<Record<Name, HostAction>>;
  /** Whose booking, for a screen reader: every row has a "Seat". */
  readonly about: string;
  /** The act being sent from this row, if any. */
  readonly busy: Name | null;
  /** Another row is being sent. */
  readonly disabled: boolean;
  readonly onAct: (name: Name) => void;
  readonly testID: string;
}) {
  const theme = useTheme();
  const [asking, setAsking] = useState<Name | null>(null);
  const question =
    asking !== null && offered.includes(asking) ? actions[asking].confirm : undefined;

  if (offered.length === 0) return null;

  if (asking !== null && question !== undefined) {
    return (
      <View style={{ gap: theme.space[2] }} testID={`${testID}-confirm`}>
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
        >
          {question}
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          <Button
            size="sm"
            variant="danger"
            disabled={disabled}
            onPress={() => {
              setAsking(null);
              onAct(asking);
            }}
            testID={`${testID}-yes`}
          >
            Yes
          </Button>
          <Button size="sm" variant="ghost" onPress={() => setAsking(null)} testID={`${testID}-no`}>
            Never mind
          </Button>
        </View>
      </View>
    );
  }

  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
      {offered.map((name) => {
        const { label, confirm } = actions[name];
        return (
          <Button
            key={name}
            size="sm"
            variant={confirm === undefined ? 'primary' : 'secondary'}
            accessibilityLabel={`${label}, ${about}`}
            loading={busy === name}
            disabled={disabled || busy !== null}
            onPress={() => (confirm === undefined ? onAct(name) : setAsking(name))}
            testID={`${testID}-${name}`}
          >
            {label}
          </Button>
        );
      })}
    </View>
  );
}
