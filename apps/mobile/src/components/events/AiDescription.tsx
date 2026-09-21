/**
 * `EVT-3`'s AI generation, as a control beside the description field (P84a's
 * route, the web's surface at P84e, the phone's here).
 *
 * ## It fills the form; it saves nothing
 *
 * `POST /events/ai-generate` answers a title and a description and writes
 * neither. This hands the description to the Details section's own state, and
 * the organizer reads it, edits it and presses Save — which is the route with
 * the row lock and the limits. A button that saved would be a second path into
 * that write, under a machine's name.
 *
 * Only the description is taken. The route answers a title as well, and the
 * web discards it for the reason this does: the organizer already typed a
 * title to create the draft, and replacing what somebody wrote with what a
 * model guessed is not what "write a description for me" offered.
 *
 * ## One sentence for every refusal
 *
 * `event.ai_generate` is a **quota**: `RequiresGuard` spends a generation
 * before a model is asked, and only a throw hands it back. So there is no
 * "nothing to suggest" answer — there is a description, or one 503, and every
 * way the model can fail to help reads the same because none of them is a
 * thing the organizer could do differently.
 *
 * The whole control is drawn only where `can('event.ai_generate')` allows,
 * which the screen resolves once for the page.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import type { EventAiDraft } from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { AI_PROMPT_MAX, generateEventDraft } from '@/lib/api/ai';
import { AI_DESCRIPTION_COPY as COPY } from '@/lib/ai/copy';
import { useAiAsk } from '@/lib/ai/use-ai-ask';

export function AiDescription({ onDraft }: { onDraft: (description: string) => void }) {
  const theme = useTheme();
  const [prompt, setPrompt] = useState('');
  const ask = useAiAsk<EventAiDraft>(async () => {
    const draft = await generateEventDraft(prompt.trim());
    onDraft(draft.description);
    return draft;
  }, COPY.failed);

  return (
    <View
      testID="ai-description"
      style={{
        gap: theme.space[2],
        padding: theme.space[3],
        borderRadius: theme.radius.card,
        borderWidth: 1,
        borderColor: theme.colors.border,
      }}
    >
      <Input
        label={COPY.prompt}
        value={prompt}
        onChangeText={setPrompt}
        maxLength={AI_PROMPT_MAX}
        testID="ai-description-prompt"
      />

      {/*
        One line for every failure, and no per-step notice: on a quota key a
        step the reader could act on is not one of the outcomes — `can()` has
        already allowed, or this control was not drawn.
      */}
      {ask.error === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          testID="ai-description-error"
          style={{ ...theme.type.bodySm, color: theme.colors.danger }}
        >
          {ask.error}
        </Text>
      )}

      <Button
        variant="secondary"
        onPress={ask.ask}
        loading={ask.pending}
        disabled={ask.pending || prompt.trim().length === 0}
        testID="ai-description-ask"
      >
        {COPY.button}
      </Button>
    </View>
  );
}
