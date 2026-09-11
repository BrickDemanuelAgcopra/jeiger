'use client';

import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import { Badge } from './badge.js';
import { Button } from './button.js';
import { Card } from './card.js';
import { Icon } from './icon.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs.js';

/** What a participant may counter (feature map §12, PDD §8.2). */
export type CounterProposalKind = 'percent' | 'date' | 'venue';

export interface CounterProposalPanelProps {
  kind: CounterProposalKind;
  onKindChange: (kind: CounterProposalKind) => void;
  /** 1-based. Compared against `max` only for display — the limit is enforced server-side. */
  round: number;
  /** `event.counter_proposal_max_rounds` (PDD §21), resolved by the caller. */
  maxRounds: number;
  /** Which kinds this event allows. Omit to allow all three. */
  kinds?: readonly CounterProposalKind[];
  /** The editor for the active kind — a `CostShareTable`, date inputs, a venue `Select`. */
  children: ReactNode;
  /** The free-text note field. */
  note?: ReactNode;
  onBack: () => void;
  onSubmit: () => void;
  busy?: boolean;
  className?: string;
}

/** All three kinds, hoisted so the default prop keeps a stable identity. */
const ALL_KINDS: readonly CounterProposalKind[] = ['percent', 'date', 'venue'];

const KIND_LABEL: Record<CounterProposalKind, string> = {
  percent: 'Share %',
  date: 'Date',
  venue: 'Venue',
};

/**
 * The counter-proposal editor on the invitation form (feature map §12).
 *
 * The round counter is prominent by design: counter-proposals are bounded
 * (`event.counter_proposal_max_rounds`) and a participant spending their last
 * round without knowing it is the failure this badge exists to prevent. It is
 * display only — the server refuses a round past the limit; a hidden button
 * never has been an authorization boundary.
 *
 * The three kinds are tabs rather than three separate forms because only one
 * can be submitted per round, and tabs make that mutual exclusion visible.
 */
export function CounterProposalPanel({
  kind,
  onKindChange,
  round,
  maxRounds,
  kinds = ALL_KINDS,
  children,
  note,
  onBack,
  onSubmit,
  busy,
  className,
}: CounterProposalPanelProps) {
  return (
    <Card
      data-slot="counter-proposal-panel"
      className={cn('animate-fade-up gap-3.5 border-uv p-5', className)}
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="type-h3">Counter-propose</h3>
        <Badge tone="uv" mono>
          round {round} / {maxRounds}
        </Badge>
      </div>

      <Tabs
        value={kind}
        onValueChange={(next) => onKindChange(next as CounterProposalKind)}
        className="gap-3.5"
      >
        <TabsList variant="segmented" size="sm" aria-label="What to counter-propose">
          {kinds.map((option) => (
            <TabsTrigger key={option} value={option} variant="segmented" size="sm">
              {KIND_LABEL[option]}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={kind} className="grid gap-3.5">
          {children}
          {note}
        </TabsContent>
      </Tabs>

      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onBack} disabled={busy}>
          Back
        </Button>
        <Button variant="uv" onClick={onSubmit} loading={busy} iconRight={<Icon name="send" />}>
          Send counter-proposal
        </Button>
      </div>
    </Card>
  );
}
