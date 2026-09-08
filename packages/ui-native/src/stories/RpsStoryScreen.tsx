import type { RpsClientMessage, RpsViewState } from '@jeiger/contracts';
import { useCallback, useState, type ReactNode } from 'react';
import { ScrollView, Text, View } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Button } from '../core/Button';
import { Icon } from '../core/Icon';
import { Card } from '../commerce/Card';
import { RPS_FIXTURES, RPS_HISTORY, RPS_NOW, type RpsFixtureName } from '../fixtures/rps';
import { ArenaFloor } from '../game/ArenaFloor';
import { MechGlyph } from '../game/MechGlyph';
import { RpsArena2D } from '../game/RpsArena2D';
import { RpsChallengeCard } from '../game/RpsChallengeCard';
import { RpsFallbackNotice } from '../game/RpsFallbackNotice';
import { RpsHistoryRow } from '../game/RpsHistoryRow';
import { RpsHud } from '../game/RpsHud';
import { RpsResultSheet } from '../game/RpsResultSheet';
import type { RpsMessageComposer } from '../game/messages';

/**
 * Every RPS state, rendered from `RPS_FIXTURES`.
 *
 * The sibling of `StoryScreen`, and deliberately not Storybook, for the reason
 * recorded there: `@storybook/react-native` needs a host app that does not exist
 * until P34, plus a Metro config and a simulator, none of which CI has. A plain
 * component renders on a device *and* under React Native Testing Library, which
 * is what lets `test/rps-story-screen.test.tsx` assert that every fixture has a
 * surface.
 *
 * Nothing here talks to a room. `compose` returns a canned message so the
 * arena's commit and reveal buttons can be exercised; `messages` collects what
 * the components emitted, which is the only feedback a story needs.
 */
export interface RpsStoryScreenProps {
  /** Restrict to one section, for a focused dev route. */
  only?: RpsSectionName;
  /** Draw the reduced-motion variants (WCAG 2.3.3). */
  reducedMotion?: boolean;
  testID?: string;
}

export type RpsSectionName = 'Challenges' | 'Arena' | 'Results' | 'Interruptions' | 'History';

const SECTIONS: readonly RpsSectionName[] = [
  'Challenges',
  'Arena',
  'Results',
  'Interruptions',
  'History',
];

/** Which fixtures each section renders, and how. */
const CHALLENGES: readonly RpsFixtureName[] = ['challengeSent', 'waitingForOpponent'];
const ARENA: readonly RpsFixtureName[] = [
  'waitingForOpponent',
  'cycleOpen',
  'cycleClosing',
  'committedWaiting',
  'opponentReconnecting',
  'revealPending',
  'revealed',
];
const RESULTS: readonly RpsFixtureName[] = [
  'cycleResult',
  'cycleForfeit',
  'cycleDoubleNoPick',
  'matchWon',
  'matchLost',
];
const INTERRUPTIONS: readonly RpsFixtureName[] = [
  'outageGrace',
  'fiftyFiftyFallback',
  'cancelled',
  'expired',
];

/** `rps.cycle_minutes = 30` (PDD §21) — a story value, passed in like the real one. */
const CYCLE_SECONDS = 30 * 60;
/** `rps.reminders = [10, 1]` (PDD §21). */
const REMINDERS = [10, 1] as const;

export function RpsStoryScreen({ only, reducedMotion = false, testID }: RpsStoryScreenProps) {
  const theme = useTheme();
  const [sent, setSent] = useState<readonly RpsClientMessage[]>([]);
  const [result, setResult] = useState<RpsFixtureName | null>(null);

  const compose = useCallback<RpsMessageComposer>((intent) => {
    switch (intent.kind) {
      case 'commit':
        return { type: 'commit', hash: STORY_HASH };
      case 'reveal':
        return { type: 'reveal', pick: 'rock', nonce: STORY_NONCE };
      case 'emote':
        return { type: 'emote', emote: intent.emote };
    }
  }, []);

  const onMessage = useCallback((message: RpsClientMessage) => {
    setSent((current) => [...current, message]);
  }, []);

  const show = (section: RpsSectionName) => only === undefined || only === section;

  return (
    <View
      testID={testID ?? 'rps-story-screen'}
      style={{ flex: 1, backgroundColor: theme.colors.canvas }}
    >
      <ScrollView
        contentContainerStyle={{
          padding: theme.space[4],
          paddingBottom: theme.space[20],
          gap: theme.space[8],
        }}
      >
        <View style={{ gap: theme.space[2] }}>
          <Text
            accessibilityRole="header"
            style={{ ...theme.type.h2, color: theme.colors.foreground }}
          >
            Rock-Paper-Scissors
          </Text>
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            Every state in PDD §9.1, from `RPS_FIXTURES`. Nothing here is connected to a room: these
            components render a view-state and emit messages, and the server decides everything
            else.
          </Text>
          <View style={{ flexDirection: 'row', gap: theme.space[3], alignItems: 'center' }}>
            <MechGlyph kind="rock" size={GLYPH} />
            <MechGlyph kind="paper" size={GLYPH} />
            <MechGlyph kind="scissors" size={GLYPH} />
          </View>
        </View>

        {show('Challenges') ? (
          <Section title="Challenges">
            {CHALLENGES.map((name) => (
              <RpsChallengeCard
                key={name}
                state={RPS_FIXTURES[name]}
                now={RPS_NOW}
                testID={`rps-challenge-${name}`}
                action={
                  <Button size="sm" iconRight={<Icon name="arrow-right" size={16} />}>
                    Enter the arena
                  </Button>
                }
              />
            ))}
          </Section>
        ) : null}

        {show('Arena') ? (
          <Section title="Arena">
            {ARENA.map((name) => (
              <ArenaPanel key={name} name={name} state={RPS_FIXTURES[name]}>
                <RpsArena2D
                  state={RPS_FIXTURES[name]}
                  compose={compose}
                  onMessage={onMessage}
                  cycleSeconds={CYCLE_SECONDS}
                  now={RPS_NOW}
                  reducedMotion={reducedMotion}
                  testID={`rps-arena-${name}`}
                />
                <RpsHud
                  state={RPS_FIXTURES[name]}
                  reminders={REMINDERS}
                  testID={`rps-hud-${name}`}
                />
              </ArenaPanel>
            ))}
          </Section>
        ) : null}

        {show('Results') ? (
          <Section title="Results">
            {/* One sheet, opened per state. Five modals stacked at once is a
                thing a story can do and a device cannot, and a story that only
                works in Jest is not showing the design. */}
            {RESULTS.map((name) => (
              <Button
                key={name}
                variant="secondary"
                fullWidth
                onPress={() => setResult(name)}
                testID={`rps-open-result-${name}`}
              >
                {name}
              </Button>
            ))}
            <RpsResultSheet
              state={RPS_FIXTURES[result ?? 'matchWon']}
              open={result !== null}
              onClose={() => setResult(null)}
              testID="rps-result-sheet"
              shareSlot={
                <Button variant="ghost" fullWidth iconLeft={<Icon name="share-2" size={16} />}>
                  Share the clash
                </Button>
              }
            />
          </Section>
        ) : null}

        {show('Interruptions') ? (
          <Section title="Interruptions">
            {INTERRUPTIONS.map((name) => (
              <RpsFallbackNotice
                key={name}
                state={RPS_FIXTURES[name]}
                now={RPS_NOW}
                testID={`rps-fallback-${name}`}
                actions={
                  <Button variant="secondary" fullWidth>
                    Open the event
                  </Button>
                }
              />
            ))}
          </Section>
        ) : null}

        {show('History') ? (
          <Section title="History">
            <Card padding={0} style={{ overflow: 'hidden' }}>
              {RPS_HISTORY.map((entry) => (
                <RpsHistoryRow
                  key={entry.when}
                  state={entry.state}
                  when={entry.when}
                  testID={`rps-history-${entry.when.replaceAll(' ', '-')}`}
                />
              ))}
            </Card>
          </Section>
        ) : null}

        <Section title="Emitted">
          <Text style={{ ...theme.type.mono, color: theme.colors.foregroundMuted }}>
            {sent.length === 0 ? 'nothing sent yet' : sent.map(describe).join('\n')}
          </Text>
        </Section>
      </ScrollView>
    </View>
  );
}

const GLYPH = 40;
const PANEL_HEIGHT = 420;
const STORY_HASH = '0'.repeat(64);
const STORY_NONCE = 'a'.repeat(32);

function Section({ title, children }: { title: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space[3] }}>
      <Text
        accessibilityRole="header"
        style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}
      >
        {title}
      </Text>
      {children}
    </View>
  );
}

/**
 * An arena at a fixed height with the HUD stacked over it.
 *
 * This is the stacking P63 uses in the real app, with `<GLView/>` in place of
 * `RpsArena2D` when `rps.render_mode` is `3d` — which is the point of the HUD
 * being a transparent overlay rather than a header.
 */
function ArenaPanel({
  name,
  state,
  children,
}: {
  name: string;
  state: RpsViewState;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space[2] }}>
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
        {`${name} · ${state.phase}`}
      </Text>
      <View
        style={{
          height: PANEL_HEIGHT,
          borderRadius: theme.radius.card,
          overflow: 'hidden',
          borderWidth: 1,
          borderColor: theme.colors.border,
        }}
      >
        <ArenaFloor />
        {children}
      </View>
    </View>
  );
}

function describe(message: RpsClientMessage): string {
  switch (message.type) {
    case 'commit':
      return `commit ${message.hash.slice(0, 8)}…`;
    case 'reveal':
      return `reveal ${message.pick}`;
    case 'emote':
      return `emote ${message.emote}`;
  }
}

export { SECTIONS as RPS_STORY_SECTIONS };
