import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Checkbox } from '../components/checkbox.js';
import { Icon } from '../components/icon.js';
import { Input } from '../components/input.js';
import { RadioGroup } from '../components/radio-group.js';
import { Select } from '../components/select.js';
import { Switch } from '../components/switch.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/tabs.js';
import { venues } from '../fixtures/consumer-kit.js';
import type { CostShareScheme } from '../tokens.js';

const meta = {
  title: 'Core/Forms',
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Fields: Story = {
  render: () => (
    <div className="grid max-w-130 gap-4">
      <Input label="Title" size="lg" defaultValue="Ramen night before the late show" />
      <div className="grid grid-cols-2 gap-3">
        <Input
          label="Venue"
          defaultValue="Kōya Izakaya"
          trailing={<Icon name="search" className="size-4" />}
          hint="Venue-capable · capacity 24"
        />
        <Input
          label="Date & time"
          defaultValue="Fri 20 Sep · 20:00"
          leading={<Icon name="calendar" className="size-4" />}
        />
      </div>
      <Input
        label="Start"
        defaultValue="20:00"
        mono
        leading={<Icon name="clock" className="size-4" />}
      />
      <Input label="Share" defaultValue="140" error="Shares must total 100%." mono />
      <Select
        label="Timezone"
        options={['America/Los_Angeles', 'America/New_York', 'Europe/Berlin']}
        hint="Times on the invitation are shown in the invitee's own zone."
      />
      <Select
        label="Venue-capable business"
        options={venues.map((venue) => venue.name)}
        hint="A new venue re-requests availability."
      />
    </div>
  ),
};

export const Toggles: Story = {
  render: () => (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center gap-6">
        <Switch label="Date Mode" tone="uv" defaultChecked />
        <Switch label="Open now" />
        <Switch label="Compact" size="sm" defaultChecked />
        <Switch label="Unavailable" disabled />
      </div>
      <div className="grid gap-3">
        <Checkbox
          label="Request availability now"
          description="Otherwise the venue is asked once the event is confirmed."
          defaultChecked
        />
        <Checkbox label="Notify me when someone counter-proposes" />
      </div>
    </div>
  ),
};

/** The cost-share scheme picker (PDD §8.3, feature map §12). */
export const SchemeChoice: Story = {
  render: function SchemeChoiceStory() {
    const [scheme, setScheme] = useState<CostShareScheme>('RPS_CHALLENGE');
    return (
      <div className="grid max-w-130 gap-6">
        <RadioGroup
          value={scheme}
          onValueChange={(next) => setScheme(next as CostShareScheme)}
          options={[
            {
              value: 'RPS_CHALLENGE',
              label: 'RPS Challenge',
              description: 'Best of 3 · winner free, loser pays',
              icon: <Icon name="gamepad-2" className="size-4.5" />,
            },
            {
              value: 'ORGANIZER_ALL',
              label: 'I cover everything',
              description: 'Free for participants',
              icon: <Icon name="hand-coins" className="size-4.5" />,
            },
            {
              value: 'FIFTY_FIFTY',
              label: '50 / 50',
              icon: <Icon name="divide" className="size-4.5" />,
            },
            {
              value: 'CUSTOM',
              label: 'Custom %',
              description: '10% steps, sum = 100%',
              icon: <Icon name="percent" className="size-4.5" />,
            },
          ]}
        />
        <RadioGroup
          layout="row"
          defaultValue="EQUAL"
          options={[
            {
              value: 'ORGANIZER_ALL',
              label: 'I cover it',
              icon: <Icon name="hand-coins" className="size-4.5" />,
            },
            {
              value: 'EQUAL',
              label: 'Equal split',
              icon: <Icon name="divide" className="size-4.5" />,
            },
            {
              value: 'CUSTOM',
              label: 'Custom %',
              icon: <Icon name="percent" className="size-4.5" />,
            },
          ]}
        />
      </div>
    );
  },
};

export const TabShapes: Story = {
  render: () => (
    <div className="grid gap-8">
      <Tabs defaultValue="meetup" className="grid gap-3">
        <TabsList aria-label="Event type">
          <TabsTrigger value="meetup">Meetup Event</TabsTrigger>
          <TabsTrigger value="date">Date Event</TabsTrigger>
        </TabsList>
        <TabsContent value="meetup" className="type-body-sm text-foreground-muted">
          Up to 50 participants · standalone or in a group.
        </TabsContent>
        <TabsContent value="date" className="type-body-sm text-foreground-muted">
          Two people · standalone · Date Mode required.
        </TabsContent>
      </Tabs>

      <Tabs defaultValue="queue" className="grid gap-3">
        <TabsList variant="underline" aria-label="Moderation sections">
          <TabsTrigger variant="underline" value="queue" count={12}>
            Queue
          </TabsTrigger>
          <TabsTrigger variant="underline" value="escalated" count={3}>
            Escalated
          </TabsTrigger>
          <TabsTrigger variant="underline" value="resolved">
            Resolved
          </TabsTrigger>
        </TabsList>
        <TabsContent value="queue" className="type-body-sm text-foreground-muted">
          Reports awaiting a first decision.
        </TabsContent>
        <TabsContent value="escalated" className="type-body-sm text-foreground-muted">
          Raised to a senior moderator.
        </TabsContent>
        <TabsContent value="resolved" className="type-body-sm text-foreground-muted">
          Closed in the last 30 days.
        </TabsContent>
      </Tabs>
    </div>
  ),
};
