/** One message in a thread, on its own side. Shared by the consumer's thread and a business's. */

import { Text, View } from 'react-native';
import type { Message } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { ExtraBubble } from '@/components/messaging/ExtraBubble';

export function MessageBubble({ message, mine }: { message: Message; mine: boolean }) {
  const theme = useTheme();

  if (message.deletedAt !== null) {
    return (
      <Text
        style={{
          ...theme.type.caption,
          color: theme.colors.foregroundSubtle,
          alignSelf: mine ? 'flex-end' : 'flex-start',
        }}
      >
        Message deleted
      </Text>
    );
  }

  return (
    <View
      accessibilityRole="text"
      style={{
        alignSelf: mine ? 'flex-end' : 'flex-start',
        maxWidth: '80%',
        gap: theme.space[2],
        padding: theme.space[3],
        borderRadius: theme.radius.card,
        backgroundColor: mine ? theme.colors.brandSoft : theme.colors.surface,
      }}
      testID={`message-${message.id}`}
    >
      {message.payload === null ? null : <ExtraBubble payload={message.payload} mine={mine} />}
      {message.body === '' ? null : (
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>{message.body}</Text>
      )}
      {message.attachmentIds.length === 0 ? null : (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
          {message.attachmentIds.length === 1
            ? '1 attachment'
            : `${String(message.attachmentIds.length)} attachments`}
        </Text>
      )}
    </View>
  );
}
