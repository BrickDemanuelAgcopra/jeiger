/**
 * `AI-1` · feature map §33 — the AI event planner (P84a's route, the web's
 * surface at P84e, the phone's here).
 *
 * One ask produces three suggestions: a bookable venue, Theme products and a
 * legal cost split. Each is picked **by tag** from candidates the API offered —
 * the venue index and the masonry's own product pool — so a suggestion is
 * always a row that exists; anything the model named that was not offered is
 * dropped before it leaves the server (ADR-096 §4).
 *
 * ## It suggests, and this component applies nothing
 *
 * There is no "apply this plan" (ADR-096 §6, PRD §12 q587). The organizer
 * carries each section into the Venue, Themes and Sharing-the-cost sections of
 * the same screen, each of which keeps its own row lock, its own `can()` check
 * and its own refusal; a button here that wrote through three modules would be
 * a second path into all three rules, and the first thing to go wrong would be
 * a venue bound with no `assertMayBookVenue` behind it. The web ends each
 * section with an anchor to the form that owns it; on a phone the sections are
 * further down the same scroll, so each one names where to go instead of
 * pretending to be a link to nowhere.
 *
 * ## Why the whole panel can refuse
 *
 * The route is gated on `event.ai_generate`, which §29 sells as a **quota** —
 * the guard spends a generation before the model is asked, and only a throw
 * hands it back. So there is no "no plan available" answer to render: there is
 * a plan, or one 503 with one sentence.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import type { EventPlanSuggestion } from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { AI_PROMPT_MAX, suggestEventPlan } from '@/lib/api/ai';
import { AI_PLAN_COPY as COPY } from '@/lib/ai/copy';
import { useAiAsk } from '@/lib/ai/use-ai-ask';

export function AiPlanner({
  eventId,
  /**
   * Who each party is, by the name the cost-sharing table already uses — a
   * lookup rather than a formatter. `null` for an event with no cost share,
   * which is also the signal that there is no split to render.
   */
  partyNames,
}: {
  eventId: string;
  partyNames: Readonly<Record<string, string>> | null;
}) {
  const theme = useTheme();
  const [prompt, setPrompt] = useState('');
  const ask = useAiAsk<EventPlanSuggestion>(
    async () => suggestEventPlan(eventId, prompt),
    COPY.failed,
  );
  const plan = ask.answer;

  return (
    <View style={{ gap: theme.space[3] }} testID="ai-planner">
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
        {COPY.description}
      </Text>

      <Input
        label={COPY.prompt}
        value={prompt}
        onChangeText={setPrompt}
        maxLength={AI_PROMPT_MAX}
        testID="ai-plan-prompt"
      />

      {ask.error === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          testID="ai-plan-error"
          style={{ ...theme.type.bodySm, color: theme.colors.danger }}
        >
          {ask.error}
        </Text>
      )}

      <Button
        variant="secondary"
        onPress={ask.ask}
        loading={ask.pending}
        disabled={ask.pending}
        testID="ai-plan-ask"
      >
        {COPY.button}
      </Button>

      {plan === undefined ? null : (
        <View testID="ai-plan" style={{ gap: theme.space[4] }}>
          {/* Said once, above the sections: nothing below has been saved. A
              reader who assumed otherwise would leave the screen believing
              their event had a venue. */}
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            {COPY.nothingSaved}
          </Text>

          {plan.venue === null ? null : (
            <PlanSection heading={COPY.venueHeading} testID="ai-plan-venue">
              <Suggestion name={plan.venue.name} why={plan.venue.why} />
            </PlanSection>
          )}

          {plan.products.length === 0 ? null : (
            <PlanSection heading={COPY.themeHeading} testID="ai-plan-theme">
              {plan.products.map((product) => (
                <Suggestion key={product.productId} name={product.name} why={product.why} />
              ))}
            </PlanSection>
          )}

          {plan.split === null || partyNames === null ? null : (
            <PlanSection heading={COPY.splitHeading} testID="ai-plan-split">
              {/*
                The percentages are the model's, checked server-side with the
                cost-share form's own `previewCustomShareErrors` and never
                rounded to the nearest legal step — a 33/67 quietly becoming
                30/70 would be a different answer offered under its name
                (ADR-096 §5).
              */}
              {plan.split.shares.map((share) => (
                <View
                  key={share.party}
                  accessible
                  accessibilityLabel={`${partyNames[share.party] ?? share.party}: ${String(share.pct)}%`}
                  style={{
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    gap: theme.space[3],
                  }}
                >
                  <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                    {partyNames[share.party] ?? share.party}
                  </Text>
                  <Text style={{ ...theme.type.mono, color: theme.colors.foreground }}>
                    {`${String(share.pct)}%`}
                  </Text>
                </View>
              ))}
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {plan.split.why}
              </Text>
            </PlanSection>
          )}
        </View>
      )}
    </View>
  );
}

function PlanSection({
  heading,
  children,
  testID,
}: {
  heading: string;
  children: React.ReactNode;
  testID: string;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space[1] }} testID={testID}>
      <Text
        accessibilityRole="header"
        style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}
      >
        {heading}
      </Text>
      {children}
    </View>
  );
}

function Suggestion({ name, why }: { name: string; why: string }) {
  const theme = useTheme();
  return (
    <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
      <Text style={{ color: theme.colors.foreground }}>{name}</Text>
      {` — ${why}`}
    </Text>
  );
}
