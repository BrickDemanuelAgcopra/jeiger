/**
 * What an AI panel shows once the button has been pressed (P84f).
 *
 * One component rather than three copies of the same `if`, because the order
 * the three outcomes are tried in *is* the rule: a refusal `can()` has a
 * sentence for wins over everything, then the API's own words, then the
 * content, then "nothing to show". Getting that order wrong on one surface and
 * not another is how the phone ends up telling somebody the platform has no
 * ideas about their friend when what happened is that their account does not
 * carry the capability.
 *
 * It carries no copy of its own: every sentence is passed in from the
 * feature's own table in `lib/ai/copy.ts`.
 */

import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { useTheme } from '@jeiger/ui-native';

import type { AiAsk } from '@/lib/ai/use-ai-ask';

export interface AiAnswerProps<T> {
  ask: AiAsk<T>;
  /** The feature's per-step sentences, from its copy table. */
  deniedCopy: Readonly<Record<string, string>>;
  /** What to say when the answer came back with nothing in it. */
  unavailable: string;
  /** Whether this answer is worth drawing — the contracts' `has*` predicate. */
  hasContent: (answer: T) => boolean;
  children: (answer: T) => ReactNode;
  /** Prefix for the three states' test ids: `<id>-denied`, `<id>`, `<id>-unavailable`. */
  testID: string;
}

export function AiAnswer<T>({
  ask,
  deniedCopy,
  unavailable,
  hasContent,
  children,
  testID,
}: AiAnswerProps<T>) {
  const theme = useTheme();

  const sentence = (text: string, id: string): React.JSX.Element => (
    <Text
      accessibilityLiveRegion="polite"
      testID={id}
      style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
    >
      {text}
    </Text>
  );

  // The step first: it is the sentence the *reader* can act on, and it is
  // worded by this feature rather than by whatever the API happened to say.
  if (ask.denied !== undefined)
    return sentence(deniedCopy[ask.denied] ?? unavailable, `${testID}-denied`);
  if (ask.error !== null) return sentence(ask.error, `${testID}-error`);
  if (ask.answer === undefined) return null;
  if (!hasContent(ask.answer)) return sentence(unavailable, `${testID}-unavailable`);

  return (
    <View testID={testID} style={{ gap: theme.space[2] }}>
      {children(ask.answer)}
    </View>
  );
}
