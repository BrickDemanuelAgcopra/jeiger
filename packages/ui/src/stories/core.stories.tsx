import type { Meta, StoryObj } from '@storybook/react-vite';
import { Avatar } from '../components/avatar.js';
import { Badge } from '../components/badge.js';
import { BarChart, BreakdownBars } from '../components/bar-chart.js';
import { Button } from '../components/button.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/card.js';
import { ICON_NAMES, Icon } from '../components/icon.js';
import { IconButton } from '../components/icon-button.js';
import { Tag } from '../components/tag.js';
import { Wordmark } from '../components/wordmark.js';
import { EVENT_STATES } from '../tokens.js';

const meta = {
  title: 'Core/Primitives',
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-2 border-b border-border pb-4">
      <code className="type-label text-foreground-subtle">{label}</code>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </div>
  );
}

export const Buttons: Story = {
  render: () => (
    <div className="grid gap-4">
      <Row label="variants">
        <Button>Create event</Button>
        <Button variant="uv">Suggest a date</Button>
        <Button variant="secondary">Save draft</Button>
        <Button variant="outline">Reject</Button>
        <Button variant="ghost">Cancel</Button>
        <Button variant="danger">Delete</Button>
        <Button variant="link">Learn more</Button>
      </Row>
      <Row label="sizes">
        <Button size="sm">Small</Button>
        <Button size="md">Medium</Button>
        <Button size="lg">Large</Button>
        <Button size="xl">Extra large</Button>
      </Row>
      <Row label="icons and state">
        <Button iconLeft={<Icon name="calendar-plus" />}>Create event</Button>
        <Button iconRight={<Icon name="send" />}>Send invitations</Button>
        <Button loading>Sending</Button>
        <Button disabled>Unavailable</Button>
      </Row>
      <Row label="glass — over a photograph or a sticky bar">
        <Button variant="glass">Share</Button>
        <IconButton label="Share this product" variant="glass">
          <Icon name="share" />
        </IconButton>
      </Row>
    </div>
  ),
};

export const IconButtons: Story = {
  render: () => (
    <div className="grid gap-4">
      <Row label="variants">
        {(['secondary', 'ghost', 'glass', 'primary', 'uv'] as const).map((variant) => (
          <IconButton key={variant} label={`Notifications (${variant})`} variant={variant}>
            <Icon name="bell" />
          </IconButton>
        ))}
      </Row>
      <Row label="sizes — each keeps a 44px target regardless of the visible circle">
        <IconButton label="Filters, small" size="sm">
          <Icon name="sliders-horizontal" />
        </IconButton>
        <IconButton label="Filters, medium" size="md">
          <Icon name="sliders-horizontal" />
        </IconButton>
        <IconButton label="Filters, large" size="lg">
          <Icon name="sliders-horizontal" />
        </IconButton>
      </Row>
    </div>
  ),
};

export const Badges: Story = {
  render: () => (
    <div className="grid gap-4">
      <Row label="tones">
        {(
          ['neutral', 'ember', 'uv', 'success', 'warning', 'danger', 'solid', 'glass'] as const
        ).map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
      </Row>
      <Row label="event states — colour plus label, never colour alone">
        {EVENT_STATES.map((state) => (
          <Badge key={state} state={state} />
        ))}
      </Row>
      <Row label="mono — the telemetry voice">
        <Badge mono>⌘K</Badge>
        <Badge mono tone="uv" size="sm">
          round 1 / 3
        </Badge>
        <Badge mono tone="glass" dot>
          secure link · expires in 71h
        </Badge>
      </Row>
    </div>
  ),
};

export const Tags: Story = {
  render: () => (
    <div className="grid gap-4">
      <Row label="filter chips">
        <Tag selected>Near me</Tag>
        <Tag>Open now</Tag>
        <Tag>Under $50</Tag>
        <Tag size="sm">Venue-capable</Tag>
      </Row>
      <Row label="removable — two sibling controls, both reachable by keyboard">
        <Tag selected removable icon={<Icon name="package" className="size-3.5" />}>
          Tonkotsu ramen set for two
        </Tag>
        <Tag icon={<Icon name="plus" className="size-3.5" />}>Add product</Tag>
      </Row>
    </div>
  ),
};

export const Avatars: Story = {
  render: () => (
    <div className="grid gap-4">
      <Row label="sizes">
        {(['xs', 'sm', 'md', 'lg', 'xl'] as const).map((size) => (
          <Avatar key={size} name="Ava Reyes" size={size} />
        ))}
      </Row>
      <Row label="verified and presence — stated in text, not only in colour">
        <Avatar name="Ava Reyes" verified />
        <Avatar name="Ravi Menon" online />
        <Avatar name="Lena Kowalski" verified online />
      </Row>
    </div>
  ),
};

export const Surfaces: Story = {
  render: () => (
    <div className="grid grid-cols-2 gap-4">
      {(['default', 'raised', 'glass', 'outline'] as const).map((variant) => (
        <Card key={variant} variant={variant}>
          <CardHeader>
            <CardTitle>{variant}</CardTitle>
            <CardDescription>
              {variant === 'default'
                ? 'A card on the page.'
                : variant === 'raised'
                  ? 'A card above other cards: a summary rail, an active panel.'
                  : variant === 'glass'
                    ? 'Over content that must stay partly visible.'
                    : 'A boundary with no fill.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <p className="type-body-sm text-foreground-muted">
              Depth says where a surface sits, not how important it is.
            </p>
          </CardContent>
        </Card>
      ))}
    </div>
  ),
};

export const Branding: Story = {
  render: () => (
    <div className="grid gap-4">
      <Row label="wordmark">
        <Wordmark size="sm" />
        <Wordmark size="md" />
        <Wordmark size="lg" />
        <Wordmark variant="mark" />
      </Row>
      <Row label="icon set">
        {ICON_NAMES.map((name) => (
          <span key={name} className="grid w-20 justify-items-center gap-1.5">
            <Icon name={name} className="size-5" />
            <code className="type-label truncate text-foreground-subtle">{name}</code>
          </span>
        ))}
      </Row>
    </div>
  ),
};

const DAYS = [3, 5, null, 0, 8, 13, 9, 2, 0, 4, 6, 11, 7, 1];

/** P89's dashboard marks: a day series with an unmeasured day, and a source breakdown. */
export const Charts: Story = {
  render: () => (
    <div className="grid max-w-xl gap-6">
      <BarChart
        title="Page views"
        points={DAYS.map((value, index) => ({
          key: String(index),
          label: `Sep ${index + 1}`,
          value,
          display: value === null ? null : String(value),
        }))}
        unmeasuredLabel="Not measured"
        tableLabel="Show as a table"
        columns={{ label: 'Day', value: 'Page views' }}
        axis={{ start: 'Sep 1', end: 'Sep 14' }}
      />
      <BreakdownBars
        title="Page views by source"
        rows={[
          { key: 'search', label: 'Search', value: 42, display: '42' },
          { key: 'feed', label: 'Home feed', value: 17, display: '17' },
          { key: 'direct', label: 'Direct', value: 3, display: '3' },
        ]}
        emptyLabel="Nothing recorded in this range."
      />
    </div>
  ),
};
