import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Button } from '../components/button.js';
import { CostShareTable, type CostShareRow } from '../components/cost-share-table.js';
import {
  CounterProposalPanel,
  type CounterProposalKind,
} from '../components/counter-proposal-panel.js';
import { EventCard } from '../components/event-card.js';
import { FundraisingProgress } from '../components/fundraising-progress.js';
import { Icon } from '../components/icon.js';
import { Input } from '../components/input.js';
import {
  InvitationDecisionBar,
  type InvitationDecision,
} from '../components/invitation-decision-bar.js';
import { InvitationOutcome } from '../components/invitation-outcome.js';
import { InvitationSummary } from '../components/invitation-summary.js';
import { NotificationToast } from '../components/toast.js';
import { EVENT_STATES, type CostShareScheme } from '../tokens.js';

/**
 * Event, cost-sharing and invitation surfaces (feature map §11 Event engine,
 * §12 Cost sharing and the proposal / counter-proposal workflow).
 */
const meta = {
  title: 'Events/Cost sharing and invitations',
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const ROWS: readonly CostShareRow[] = [
  { id: 'ava', name: 'Ava Reyes', role: 'Organizer', percent: 40 },
  { id: 'ravi', name: 'You (Ravi)', percent: 30 },
  { id: 'lena', name: 'Lena Kowalski', percent: 30, status: 'Accepted' },
];

const TOTAL_MINOR = 13_200;

export const EventCards: Story = {
  render: () => (
    <div className="grid max-w-160 gap-4">
      <EventCard
        event={{
          id: 'e1',
          title: 'Ramen night before the late show',
          kind: 'meetup',
          state: 'Sent',
          when: 'Fri 20 Sep 2026 · 20:00 PT',
          venueName: 'Kōya Izakaya',
          participantCount: 3,
          organizer: { name: 'Ava Reyes', verified: true },
        }}
        href="/events/e1"
        actions={<Button size="sm">Open</Button>}
      />
      <EventCard
        event={{
          id: 'e2',
          title: 'Ramen, then the planetarium',
          kind: 'date',
          state: 'Confirmed',
          when: 'Sat 21 Sep 2026 · 19:30 PT',
          venueName: 'Observatory Hall',
          participantCount: 2,
          organizer: { name: 'Ava Reyes', verified: true },
        }}
        href="/events/e2"
        actions={
          <Button size="sm" variant="uv" iconLeft={<Icon name="gamepad-2" />}>
            Play RPS
          </Button>
        }
      />
    </div>
  ),
};

export const EventStates: Story = {
  render: () => (
    <div className="grid max-w-160 gap-3">
      {EVENT_STATES.map((state) => (
        <EventCard
          key={state}
          event={{
            id: state,
            title: `Event in "${state}"`,
            kind: 'meetup',
            state,
            when: 'Fri 20 Sep 2026 · 20:00 PT',
            venueName: 'Cellar 42',
            participantCount: 4,
          }}
        />
      ))}
    </div>
  ),
};

/**
 * The apportionment table under each scheme (PDD §8.3). `RPS_CHALLENGE`
 * suspends apportionment entirely: the game's loser pays, so there is nothing
 * to sum to 100%.
 */
export const Apportionment: Story = {
  render: function ApportionmentStory() {
    const [rows, setRows] = useState<readonly CostShareRow[]>(ROWS);
    const schemes: readonly CostShareScheme[] = [
      'CUSTOM',
      'EQUAL',
      'ORGANIZER_ALL',
      'RPS_CHALLENGE',
    ];

    return (
      <div className="grid max-w-160 gap-6">
        <div className="grid gap-2">
          <code className="type-label text-foreground-subtle">CUSTOM · editable</code>
          <CostShareTable
            rows={rows}
            onChange={setRows}
            totalMinor={TOTAL_MINOR}
            currency="USD"
            scheme="CUSTOM"
            editable
          />
        </div>
        {schemes.slice(1).map((scheme) => (
          <div key={scheme} className="grid gap-2">
            <code className="type-label text-foreground-subtle">{scheme}</code>
            <CostShareTable
              rows={
                scheme === 'ORGANIZER_ALL'
                  ? ROWS.map((row, index) => ({ ...row, percent: index === 0 ? 100 : 0 }))
                  : scheme === 'EQUAL'
                    ? ROWS.map((row) => ({ ...row, percent: 33 }))
                    : ROWS
              }
              totalMinor={TOTAL_MINOR}
              currency="USD"
              scheme={scheme}
            />
          </div>
        ))}
      </div>
    );
  },
};

/** The whole public invitation form, end to end (feature map §12). */
export const InvitationForm: Story = {
  render: function InvitationFormStory() {
    const [mode, setMode] = useState<'review' | 'counter'>('review');
    const [decision, setDecision] = useState<InvitationDecision | null>(null);
    const [kind, setKind] = useState<CounterProposalKind>('percent');
    const [rows, setRows] = useState<readonly CostShareRow[]>(ROWS);

    if (decision) {
      return (
        <div className="mx-auto grid max-w-130 gap-5">
          <InvitationOutcome
            decision={decision}
            actions={
              <Button variant="secondary" onClick={() => setDecision(null)}>
                Back to invitation
              </Button>
            }
          >
            {decision === 'reject'
              ? 'Ava has been notified. Nothing will be charged.'
              : decision === 'counter'
                ? 'Ava can approve or reject it. The event stays open for 71 hours.'
                : 'Ava has been notified. Once everyone responds, Kōya Izakaya confirms the table and your share is charged.'}
          </InvitationOutcome>
        </div>
      );
    }

    return (
      <div className="mx-auto grid max-w-130 gap-5">
        <InvitationSummary
          details={[
            { id: 'when', icon: 'calendar', label: 'When', value: 'Fri 20 Sep 2026 · 20:00 PT' },
            { id: 'venue', icon: 'map-pin', label: 'Venue', value: 'Kōya Izakaya · 0.8 km' },
            {
              id: 'theme',
              icon: 'package',
              label: 'Theme',
              value: 'Tonkotsu ramen set for two · Natural wine flight',
            },
            { id: 'scheme', icon: 'percent', label: 'Scheme', value: 'Custom % per participant' },
          ]}
        />

        <CostShareTable rows={rows} totalMinor={TOTAL_MINOR} currency="USD" scheme="CUSTOM" />

        {mode === 'counter' ? (
          <CounterProposalPanel
            kind={kind}
            onKindChange={setKind}
            round={1}
            maxRounds={3}
            onBack={() => setMode('review')}
            onSubmit={() => setDecision('counter')}
            note={<Input label="Note to Ava (optional)" placeholder="I can do 20% — rent week." />}
          >
            {kind === 'percent' ? (
              <CostShareTable
                rows={rows}
                onChange={setRows}
                totalMinor={TOTAL_MINOR}
                currency="USD"
                scheme="CUSTOM"
                editable
              />
            ) : kind === 'date' ? (
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="New date"
                  defaultValue="Sat 21 Sep 2026"
                  leading={<Icon name="calendar" className="size-4" />}
                />
                <Input label="Start" defaultValue="19:30" mono />
              </div>
            ) : (
              <Input
                label="Venue"
                defaultValue="Cellar 42"
                leading={<Icon name="map-pin" className="size-4" />}
                hint="A new venue re-requests availability."
              />
            )}
          </CounterProposalPanel>
        ) : (
          <InvitationDecisionBar
            shareMinor={3960}
            currency="USD"
            onDecide={(next) => (next === 'counter' ? setMode('counter') : setDecision(next))}
          />
        )}

        <p className="type-caption text-center text-pretty text-foreground-subtle">
          Your share is charged only when the event is confirmed. Signed link · single use.
        </p>
      </div>
    );
  },
};

export const Notifications: Story = {
  render: () => (
    <div className="grid gap-3">
      <NotificationToast
        tone="success"
        title="Invitations sent"
        message="3 participants got an Approve / Reject / Counter form."
        onDismiss={() => undefined}
      />
      <NotificationToast
        tone="ember"
        title="Saved to Wishlist"
        message="Tonkotsu ramen set for two"
        onDismiss={() => undefined}
      />
      <NotificationToast
        tone="uv"
        title="Your RPS cycle opens"
        message="30 minutes to pick. No pick forfeits the round."
        onDismiss={() => undefined}
      />
      <NotificationToast
        tone="danger"
        title="Counter-proposal rejected"
        message="Round 3 of 3 — the event stays at the organizer's split."
        onDismiss={() => undefined}
      />
    </div>
  ),
};

/** A fundraising campaign's totals bar (`RSVP-5`, TASK-103c): under the goal, and past it. */
export const FundraisingTotals: Story = {
  render: () => (
    <div className="grid max-w-md gap-6">
      <FundraisingProgress
        value={42}
        raised="£420.00 raised"
        goal="of £1,000.00"
        percentLabel="42%"
        facts={['12 donors', '£50.00 pledged']}
        label="Raised towards the goal"
      />
      <FundraisingProgress
        value={100}
        raised="£1,400.00 raised"
        goal="of £1,000.00"
        percentLabel="140% · goal reached"
        label="Raised towards the goal"
      />
    </div>
  ),
};
