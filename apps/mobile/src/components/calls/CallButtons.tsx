/**
 * Call and Video in a thread (`SOC-3`, feature map §19 "Call"; TASK-104d, the
 * twin of the web's `CallButtons`).
 *
 * Drawn by the thread screen only where it is worth pressing (`callableThread`:
 * a `direct` or `match` thread of two people) and only inside `CallProvider` —
 * calling open here. Video only where `GET /calls/availability` allows it.
 * Everything else (a block, the other person not having written yet, a match's
 * own rules, being in a call) is the API's to decide at the press, and its
 * refusal is worded under the buttons rather than guessed at beforehand.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import type { CallMedia, CallProblem } from '@jeiger/contracts';
import { Button, Icon, useTheme } from '@jeiger/ui-native';

import { CALL_COPY, CALL_REFUSAL_COPY, SOMEONE } from '@/lib/call-copy';

import { useCalls } from './CallProvider';

export function CallButtons({
  conversationId,
  counterpartName,
  video,
}: {
  readonly conversationId: string;
  /** The other person's name, for the buttons' labels and the call screen. */
  readonly counterpartName: string | null;
  readonly video: boolean;
}) {
  const theme = useTheme();
  const calls = useCalls();
  const [problem, setProblem] = useState<CallProblem | null>(null);
  const [pending, setPending] = useState(false);

  if (calls === null) return null;
  const name = counterpartName ?? SOMEONE;

  const press = async (media: CallMedia): Promise<void> => {
    setPending(true);
    try {
      setProblem(await calls.place(conversationId, media, counterpartName));
    } finally {
      setPending(false);
    }
  };

  const icon = (glyph: 'phone' | 'video') => (
    <Icon name={glyph} size={16} color={theme.colors.foreground} />
  );

  return (
    <View style={{ gap: theme.space[2], paddingHorizontal: theme.space[4] }}>
      <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
        <Button
          variant="secondary"
          size="sm"
          disabled={pending || calls.inCall}
          iconLeft={icon('phone')}
          accessibilityLabel={CALL_COPY.buttons.voiceLabel(name)}
          onPress={() => void press('audio')}
          testID="call-voice"
        >
          {CALL_COPY.buttons.voice}
        </Button>
        {video ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={pending || calls.inCall}
            iconLeft={icon('video')}
            accessibilityLabel={CALL_COPY.buttons.videoLabel(name)}
            onPress={() => void press('video')}
            testID="call-video"
          >
            {CALL_COPY.buttons.video}
          </Button>
        ) : null}
      </View>
      {problem === null ? null : (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          testID="call-buttons-problem"
          style={{ ...theme.type.caption, color: theme.colors.danger }}
        >
          {CALL_REFUSAL_COPY[problem]}
        </Text>
      )}
    </View>
  );
}
