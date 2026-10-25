import type { CostShareScheme, FeedProduct } from '@jeiger/contracts';
import { EVENT_STATES } from '@jeiger/contracts';
import { useState, type ReactNode } from 'react';
import { ScrollView, Text, View } from 'react-native';

import { useTheme, useThemeScheme } from '../ThemeProvider';
import { Avatar } from '../core/Avatar';
import { Badge } from '../core/Badge';
import { Button } from '../core/Button';
import { Icon } from '../core/Icon';
import { IconButton, iconButtonColor } from '../core/IconButton';
import { Tag } from '../core/Tag';
import { Wordmark } from '../core/Wordmark';
import { Card } from '../commerce/Card';
import { CostShareTable } from '../commerce/CostShareTable';
import { FundraisingProgress } from '../commerce/FundraisingProgress';
import { MasonryFeed } from '../commerce/MasonryFeed';
import { Checkbox } from '../forms/Checkbox';
import { Input } from '../forms/Input';
import { Radio } from '../forms/Radio';
import { Select } from '../forms/Select';
import { Switch } from '../forms/Switch';
import { Tabs } from '../forms/Tabs';
import { CountdownRing } from '../game/CountdownRing';
import { RpsHand, type Hand } from '../game/RpsHand';
import { Sheet } from '../overlay/Sheet';
import { GlassSurface } from '../surface/GlassSurface';
import { GlassScene } from '../surface/ScreenBackdrop';
import { Toast } from '../overlay/Toast';
import { eventTotalMinor, filters, products, shareRows, viewer } from './fixtures';

/**
 * The design system's reference rendering, as a screen.
 *
 * `docs/design/Jeiger.zip` shipped this as `ExampleApp.tsx` — a standalone app
 * root with its own font loading and `ThemeProvider`. It is a component here
 * instead, so **P34 can mount it under a dev route** inside the real app, where
 * the fonts are already loaded and the provider already exists.
 *
 * Deliberately not Storybook: `@storybook/react-native` needs a host app to
 * render in, which does not exist until P34, plus a Metro config and a
 * generated story index — and it cannot run in CI without a simulator. A plain
 * component renders on a device *and* under React Native Testing Library, which
 * is how every section below is covered by `test/story-screen.test.tsx`.
 */
export interface StoryScreenProps {
  /** Restrict to one section, for a focused dev route. */
  only?: SectionName;
  testID?: string;
}

export type SectionName = 'Foundations' | 'Core' | 'Forms' | 'Overlay' | 'Commerce' | 'Game';

const SECTIONS: readonly SectionName[] = [
  'Foundations',
  'Core',
  'Forms',
  'Overlay',
  'Commerce',
  'Game',
];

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

function Row({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space[3],
      }}
    >
      {children}
    </View>
  );
}

export function StoryScreen({ only, testID }: StoryScreenProps) {
  const theme = useTheme();
  const { scheme, setScheme } = useThemeScheme();

  const [dateMode, setDateMode] = useState(false);
  const [tab, setTab] = useState('meetup');
  const [costScheme, setCostScheme] = useState<CostShareScheme>('CUSTOM');
  const [rows, setRows] = useState(shareRows);
  const [pick, setPick] = useState<Hand | null>(null);
  const [more, setMore] = useState<FeedProduct | null>(null);
  const [selectedFilters, setSelectedFilters] = useState<readonly string[]>([filters[0]]);

  const show = (section: SectionName) => only === undefined || only === section;

  return (
    // The glass scene, so the gallery sits on the same backdrop every app screen does.
    <GlassScene testID={testID ?? 'story-screen'}>
      <ScrollView
        contentContainerStyle={{
          padding: theme.space[4],
          paddingBottom: theme.space[20],
          gap: theme.space[8],
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[3] }}>
          <Wordmark size={20} />
          <View style={{ flex: 1 }} />
          <IconButton
            label={`Switch to ${theme.name === 'dark' ? 'light' : 'dark'} theme`}
            variant="ghost"
            onPress={() => setScheme(theme.name === 'dark' ? 'light' : 'dark')}
          >
            <Icon
              name={theme.name === 'dark' ? 'sun' : 'moon'}
              color={iconButtonColor(theme, 'ghost')}
            />
          </IconButton>
          <Avatar name={viewer.name} size="sm" verified />
        </View>

        {show('Foundations') ? (
          <Section title={`Foundations · ${scheme} → ${theme.name}`}>
            <Row>
              {(['brand', 'uv', 'success', 'warning', 'danger'] as const).map((token) => (
                <View key={token} style={{ gap: theme.space[1], alignItems: 'center' }}>
                  <View
                    style={{
                      width: theme.space[12],
                      height: theme.space[10],
                      borderRadius: theme.radius.sm,
                      backgroundColor: theme.colors[token],
                    }}
                  />
                  <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
                    {token}
                  </Text>
                </View>
              ))}
            </Row>
            <View style={{ gap: theme.space[2] }}>
              {(['h2', 'h3', 'title', 'body', 'bodySm', 'caption', 'label', 'price'] as const).map(
                (role) => (
                  <Text key={role} style={{ ...theme.type[role], color: theme.colors.foreground }}>
                    {role} · Find the thing. Make it an event.
                  </Text>
                ),
              )}
            </View>
          </Section>
        ) : null}

        {show('Core') ? (
          <Section title="Core">
            <Row>
              <Button onPress={() => undefined}>Create event</Button>
              <Button variant="uv" onPress={() => undefined}>
                Suggest a date
              </Button>
              <Button variant="secondary" onPress={() => undefined}>
                Save draft
              </Button>
              <Button variant="outline" onPress={() => undefined}>
                Reject
              </Button>
              <Button variant="ghost" onPress={() => undefined}>
                Cancel
              </Button>
              <Button variant="danger" onPress={() => undefined}>
                Delete
              </Button>
              <Button loading onPress={() => undefined}>
                Sending
              </Button>
              <Button disabled onPress={() => undefined}>
                Unavailable
              </Button>
            </Row>
            <Row>
              {(['secondary', 'ghost', 'glass', 'primary', 'uv'] as const).map((variant) => (
                <IconButton key={variant} label={`Notifications, ${variant}`} variant={variant}>
                  <Icon name="bell" color={iconButtonColor(theme, variant)} />
                </IconButton>
              ))}
            </Row>
            <Row>
              {EVENT_STATES.map((state) => (
                <Badge key={state} state={state} />
              ))}
            </Row>
            <Row>
              <Badge tone="ember">ember</Badge>
              <Badge tone="uv" mono>
                round 1 / 3
              </Badge>
              <Badge tone="glass" mono dot>
                secure link
              </Badge>
            </Row>
            <Row>
              {filters.map((filter) => (
                <Tag
                  key={filter}
                  size="sm"
                  selected={selectedFilters.includes(filter)}
                  onToggle={(on) =>
                    setSelectedFilters((current) =>
                      on ? [...current, filter] : current.filter((value) => value !== filter),
                    )
                  }
                >
                  {filter}
                </Tag>
              ))}
              <Tag removable onRemove={() => undefined} selected>
                Tonkotsu ramen
              </Tag>
            </Row>
            {/* Glass chips as a section switcher — the dating sections' pattern (TASK-117u4). */}
            <View
              accessibilityRole="tablist"
              accessibilityLabel="Glass chips"
              testID="story-glass-chips"
              style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}
            >
              {(['People', 'Discover', 'Matches'] as const).map((section) => (
                <Tag
                  key={section}
                  accessibilityRole="tab"
                  size="sm"
                  selected={section === 'People'}
                >
                  {section}
                </Tag>
              ))}
            </View>
            <Row>
              {(['xs', 'sm', 'md', 'lg'] as const).map((size) => (
                <Avatar key={size} name="Ava Reyes" size={size} verified={size === 'lg'} />
              ))}
            </Row>
          </Section>
        ) : null}

        {show('Forms') ? (
          <Section title="Forms">
            <Input label="Title" placeholder="Ramen night before the late show" />
            <Input label="Share" defaultValue="140" mono error="Shares must total 100%." />
            <Select
              label="Timezone"
              options={['America/Los_Angeles', 'America/New_York', 'Europe/Berlin']}
              hint="Times on the invitation use the invitee's own zone."
            />
            <Row>
              <Switch label="Date Mode" tone="uv" checked={dateMode} onChange={setDateMode} />
              <Switch label="Open now" size="sm" />
            </Row>
            <Checkbox
              label="Request availability now"
              description="Otherwise the venue is asked once the event is confirmed."
              defaultChecked
            />
            <Tabs
              variant="segmented"
              label="Event type"
              value={tab}
              onChange={setTab}
              items={[
                { id: 'meetup', label: 'Meetup Event' },
                { id: 'date', label: 'Date Event' },
              ]}
            />
            <Tabs
              label="Moderation sections"
              items={[
                { id: 'queue', label: 'Queue', count: 12 },
                { id: 'escalated', label: 'Escalated', count: 3 },
                { id: 'resolved', label: 'Resolved' },
              ]}
            />
            <Radio
              label="Cost sharing"
              value={costScheme}
              onChange={setCostScheme}
              options={[
                {
                  value: 'RPS_CHALLENGE',
                  label: 'RPS Challenge',
                  description: 'Best of 3 · winner free, loser pays',
                  icon: <Icon name="gamepad-2" color={theme.colors.foregroundMuted} />,
                },
                {
                  value: 'ORGANIZER_ALL',
                  label: 'I cover everything',
                  icon: <Icon name="hand-coins" color={theme.colors.foregroundMuted} />,
                },
                {
                  value: 'CUSTOM',
                  label: 'Custom %',
                  description: '10% steps, sum = 100%',
                  icon: <Icon name="percent" color={theme.colors.foregroundMuted} />,
                },
              ]}
            />
          </Section>
        ) : null}

        {show('Overlay') ? (
          <Section title="Overlay">
            <Toast
              tone="success"
              title="Invitations sent"
              message="3 participants got an Approve / Reject / Counter form."
              onDismiss={() => undefined}
            />
            <Toast
              tone="uv"
              title="Your RPS cycle opens"
              message="30 minutes to pick. No pick forfeits the round."
              action={
                <Button size="sm" variant="uv" onPress={() => undefined}>
                  Play
                </Button>
              }
            />
            <Button variant="secondary" onPress={() => setMore(products[0] ?? null)}>
              Open the card-actions sheet
            </Button>
          </Section>
        ) : null}

        {show('Commerce') ? (
          <Section title="Commerce">
            <Card variant="raised">
              <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>
                Ramen night before the late show
              </Text>
              <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                Fri 20 Sep 2026 · 20:00 PT · Kōya Izakaya
              </Text>
            </Card>
            <GlassSurface testID="story-glass">
              <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>
                Floating glass
              </Text>
              <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                expo-blur under the glass token, over the canvas glows
              </Text>
            </GlassSurface>
            <CostShareTable
              rows={rows}
              onChange={setRows}
              totalMinor={eventTotalMinor}
              currency="USD"
              scheme={costScheme}
              editable={costScheme === 'CUSTOM'}
            />
            <FundraisingProgress
              value={42}
              raised="$420.00 raised"
              goal="of $1,000.00"
              percentLabel="42%"
              facts={['12 donors', '$50.00 pledged']}
              label="Raised towards the goal"
              testID="story-fundraising"
            />
          </Section>
        ) : null}

        {show('Game') ? (
          <Section title="Game · rps.render_mode = 2d">
            <View style={{ alignItems: 'center', gap: theme.space[5] }}>
              <CountdownRing total={1800} remaining={1490} />
              <Row>
                {(['rock', 'paper', 'scissors'] as const).map((hand) => (
                  <RpsHand
                    key={hand}
                    kind={hand}
                    size={92}
                    selected={pick === hand}
                    onSelect={setPick}
                  />
                ))}
              </Row>
              <Button size="xl" disabled={pick === null} onPress={() => undefined}>
                Lock it in
              </Button>
            </View>
          </Section>
        ) : null}
      </ScrollView>

      {show('Commerce') ? (
        <View style={{ height: theme.space[24] * 3 }}>
          <MasonryFeed
            testID="story-masonry"
            products={products}
            onMore={setMore}
            onAction={() => undefined}
          />
        </View>
      ) : null}

      <Sheet
        open={more !== null}
        onClose={() => setMore(null)}
        title={more?.name}
        description={more ? more.business : undefined}
        footer={
          <Button variant="ghost" onPress={() => setMore(null)}>
            Close
          </Button>
        }
      >
        <Row>
          {(
            [
              ['heart', 'Like'],
              ['bookmark', 'Wishlist'],
              ['star', 'Rate'],
              ['gift', 'Gift this'],
            ] as const
          ).map(([icon, label]) => (
            <Button
              key={label}
              variant="secondary"
              accessibilityLabel={label}
              onPress={() => undefined}
            >
              <Icon name={icon} color={theme.colors.foreground} />
            </Button>
          ))}
        </Row>
        <Text style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}>
          Create event
        </Text>
        <Row>
          <Button
            variant="secondary"
            iconLeft={<Icon name="users" color={theme.colors.foreground} />}
            onPress={() => undefined}
          >
            Create Meetup
          </Button>
          <Button
            variant="uv"
            iconLeft={<Icon name="calendar-heart" color={theme.colors.uvForeground} />}
            onPress={() => undefined}
          >
            Set Up a Date
          </Button>
        </Row>
      </Sheet>
    </GlassScene>
  );
}

export { SECTIONS };
