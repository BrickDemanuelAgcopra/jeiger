/**
 * What just happened on the deck — "It's a match", "You liked Ben", a quota
 * refusal — as state held **above** the screens (P73; the web's P72
 * `dating-outcome.tsx`).
 *
 * The card that produced the outcome is gone by the time it is shown: a like
 * removes the card, and a re-read of the deck replaces the list. An outcome
 * kept in the deck's own state would vanish with the re-render that follows the
 * write, so it lives in the dating layout, which a screen change inside the
 * section does not remount.
 */

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { Button, useTheme } from '@jeiger/ui-native';

export type DatingOutcome =
  | { readonly kind: 'match'; readonly name: string }
  | { readonly kind: 'liked'; readonly name: string }
  | { readonly kind: 'passed'; readonly name: string }
  | { readonly kind: 'backtracked' }
  | { readonly kind: 'beeAccepted'; readonly name: string }
  | { readonly kind: 'beeDeclined'; readonly name: string }
  | { readonly kind: 'info'; readonly message: string }
  | { readonly kind: 'refused'; readonly message: string };

interface OutcomeState {
  readonly outcome: DatingOutcome | null;
  readonly show: (outcome: DatingOutcome | null) => void;
}

const OutcomeContext = createContext<OutcomeState>({ outcome: null, show: () => undefined });

export function DatingOutcomeProvider({ children }: { children: ReactNode }) {
  const [outcome, show] = useState<DatingOutcome | null>(null);
  const value = useMemo(() => ({ outcome, show }), [outcome]);
  return <OutcomeContext.Provider value={value}>{children}</OutcomeContext.Provider>;
}

export function useDatingOutcome(): OutcomeState {
  return useContext(OutcomeContext);
}

export function outcomeSentence(outcome: DatingOutcome): string {
  switch (outcome.kind) {
    case 'match':
      return `It's a match with ${outcome.name}!`;
    case 'liked':
      return `You liked ${outcome.name}.`;
    case 'passed':
      return `You passed on ${outcome.name}.`;
    case 'backtracked':
      return 'Your last pass was undone.';
    case 'beeAccepted':
      return `You accepted ${outcome.name}. If they accept too, it's a match.`;
    case 'beeDeclined':
      return `You declined ${outcome.name}.`;
    case 'info':
    case 'refused':
      return outcome.message;
  }
}

/** The outcome banner. A match is announced to a screen reader and offers the matches list. */
export function DatingOutcomeBanner() {
  const theme = useTheme();
  const { outcome, show } = useDatingOutcome();
  if (outcome === null) return null;

  const match = outcome.kind === 'match';
  return (
    <View
      accessibilityLiveRegion={match ? 'assertive' : 'polite'}
      accessibilityRole={outcome.kind === 'refused' ? 'alert' : 'text'}
      style={{
        marginHorizontal: theme.space[4],
        padding: theme.space[3],
        gap: theme.space[2],
        borderRadius: theme.radius.card,
        backgroundColor: match
          ? theme.colors.uvSoft
          : outcome.kind === 'refused'
            ? theme.colors.warningSoft
            : theme.colors.surfaceMuted,
      }}
      testID={match ? 'dating-match-outcome' : 'dating-outcome'}
    >
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
        {outcomeSentence(outcome)}
      </Text>
      {match ? (
        <Button
          size="sm"
          variant="uv"
          onPress={() => {
            show(null);
            router.replace('/dating/matches');
          }}
          testID="see-matches"
        >
          See your matches
        </Button>
      ) : null}
    </View>
  );
}
