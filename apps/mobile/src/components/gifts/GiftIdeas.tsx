/**
 * `AI-1` · feature map §33 — gift ideas for somebody (P84a's route, the web's
 * surface at P84e, the phone's here).
 *
 * ## Asked for, never read on load
 *
 * `GET /gifts/suggestions` asks a model synchronously, so reading it while
 * rendering somebody's profile would be one vendor call for every visit to
 * that screen (PRD §12 q601). The button is what makes the cost a decision
 * somebody made.
 *
 * ## What it is grounded in
 *
 * The recipient's **public wishlist** and **public interests** — the two
 * things that are both publicly readable and about what somebody wants. With
 * neither, the answer is "no suggestions" rather than a list drawn from what
 * the *sender* likes, which the sender would read as something the platform
 * knows about the recipient.
 *
 * Each suggestion is a real product the API picked by tag from what it offered
 * the model; anything invented was dropped before it left the server. So each
 * one opens the web checkout for that product, exactly as the phone's "Gift
 * this" already does — the card form stays on the web (P76, q474).
 *
 * Not drawn on your own profile: `viewerRelation` is echoed by the API for
 * exactly this kind of decision, and nobody buys themselves a present.
 */

import { Pressable, Text, View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { hasGiftIdeas, type GiftSuggestions } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { AiAnswer } from '@/components/ai/AiAnswer';
import { giftSuggestions } from '@/lib/api/ai';
import { giftCheckoutUrl } from '@/lib/api/gifts';
import { GIFT_IDEAS_COPY as COPY } from '@/lib/ai/copy';
import { useAiAsk } from '@/lib/ai/use-ai-ask';

export function GiftIdeas({
  recipientUserId,
  recipientName,
}: {
  recipientUserId: string;
  recipientName: string;
}) {
  const theme = useTheme();
  const ask = useAiAsk<GiftSuggestions>(async () => giftSuggestions(recipientUserId), COPY.failed);

  return (
    <View style={{ gap: theme.space[3] }} testID="gift-ideas-panel">
      <Text accessibilityRole="header" style={{ ...theme.type.h3, color: theme.colors.foreground }}>
        {COPY.heading(recipientName)}
      </Text>

      <Button
        variant="secondary"
        onPress={ask.ask}
        loading={ask.pending}
        disabled={ask.pending}
        testID="gift-ideas-ask"
      >
        {COPY.button}
      </Button>

      <AiAnswer
        ask={ask}
        deniedCopy={COPY.denied}
        unavailable={COPY.unavailable(recipientName)}
        hasContent={hasGiftIdeas}
        testID="gift-ideas"
      >
        {(answer) =>
          answer.items.map((item) => (
            <Pressable
              key={item.productId}
              accessibilityRole="link"
              accessibilityLabel={COPY.giftThis(item.productName)}
              onPress={() => void WebBrowser.openBrowserAsync(giftCheckoutUrl(item.productId))}
              testID={`gift-idea-${item.productId}`}
              style={{ gap: theme.space[1] }}
            >
              <Text style={{ ...theme.type.body, color: theme.colors.brand }}>
                {COPY.giftThis(item.productName)}
              </Text>
              <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                {`${COPY.from(item.businessName)} — ${item.why}`}
              </Text>
            </Pressable>
          ))
        }
      </AiAnswer>
    </View>
  );
}
