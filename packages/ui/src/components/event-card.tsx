import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import type { EventState } from '@jeiger/contracts';
import { Avatar } from './avatar.js';
import { Badge } from './badge.js';
import { Card } from './card.js';

export interface EventSummary {
  id: string;
  title: string;
  /** `meetup` or `date` (feature map §11, PDD §8.1). */
  kind: 'meetup' | 'date';
  state: EventState;
  /** Pre-formatted and already in the event's timezone — that conversion is the caller's. */
  when: string;
  venueName?: string;
  /** Absolute participant count, organizer included. */
  participantCount?: number;
  coverUrl?: string;
  organizer?: { name: string; avatarUrl?: string; verified?: boolean };
}

export interface EventCardProps {
  event: EventSummary;
  href?: string;
  /** Footer controls — "Open", "Manage", "Respond". */
  actions?: ReactNode;
  /** Heading level for the event title — see `ProductCard.headingLevel`. */
  headingLevel?: 2 | 3 | 4;
  className?: string;
}

const KIND_LABEL = {
  meetup: 'Meetup Event',
  date: 'Date Event',
} as const;

/**
 * The event card (feature map §11): event lists, invitation headers, the
 * organizer dashboard.
 *
 * The kind eyebrow is colour-coded — ember for a Meetup, UV for a Date, the
 * pairing used throughout the product — but it is also spelled out, so the
 * distinction survives a monochrome display and a screen reader.
 *
 * State is a `Badge state=` rather than a tone, so the six-state machine can
 * only ever be rendered with its own colours and its own labels.
 */
export function EventCard({ event, href, actions, headingLevel = 3, className }: EventCardProps) {
  const { title, kind, state, when, venueName, participantCount, coverUrl, organizer } = event;
  const Heading = `h${headingLevel}` as const;

  const meta = [
    when,
    venueName,
    participantCount === undefined
      ? null
      : `${participantCount} ${participantCount === 1 ? 'person' : 'people'}`,
  ].filter(Boolean);

  return (
    <Card
      data-slot="event-card"
      className={cn('relative isolate gap-0 overflow-hidden p-0', className)}
    >
      <div className="relative h-45">
        {coverUrl ? (
          <img src={coverUrl} alt="" className="size-full object-cover" loading="lazy" />
        ) : (
          <span aria-hidden="true" className="jg-placeholder block size-full" />
        )}
        <span aria-hidden="true" className="jg-card-scrim absolute inset-0" />

        <div className="absolute right-5 bottom-4 left-5 flex items-end justify-between gap-3 text-bone">
          <div className="min-w-0">
            <p className={cn('type-label', kind === 'date' ? 'text-uv' : 'text-ember-300')}>
              {KIND_LABEL[kind]}
            </p>
            <Heading className="type-h2 mt-1">
              {href ? (
                <a
                  href={href}
                  className="jg-stretched focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
                >
                  {title}
                </a>
              ) : (
                title
              )}
            </Heading>
          </div>
          <Badge state={state} className="z-10 shrink-0" />
        </div>
      </div>

      <div className="grid gap-3 p-5">
        {organizer ? (
          <p className="type-body-sm flex items-center gap-2.5">
            <Avatar
              name={organizer.name}
              src={organizer.avatarUrl}
              size="sm"
              verified={organizer.verified}
            />
            <span>
              <strong className="font-semibold">{organizer.name}</strong> is organizing
            </span>
          </p>
        ) : null}
        <p className="type-caption text-foreground-muted">{meta.join(' · ')}</p>
        {actions ? <div className="z-10 flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </Card>
  );
}
