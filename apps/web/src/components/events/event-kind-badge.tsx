/**
 * TASK-263 (`EVT-24`, PRD §12 q1486): which of the four Create Event entries an
 * event was made from — Meetup, Date, Party or Friendly game — as a badge with
 * the card menu's own icon, so the edit and event pages say what was made.
 */

import { Badge, Icon, type IconName } from '@jeiger/ui';
import { CREATE_KIND_ICONS, type CreateKind } from '@jeiger/contracts';

/** Each kind's colour: the Date keeps the menu's ultraviolet, the rest their own. */
const TONES = {
  meetup: 'ember',
  date: 'uv',
  party: 'success',
  game: 'warning',
} as const satisfies Record<CreateKind, 'ember' | 'uv' | 'success' | 'warning'>;

export function EventKindBadge({
  kind,
  label,
}: {
  readonly kind: CreateKind;
  readonly label: string;
}): React.JSX.Element {
  const icon: IconName = CREATE_KIND_ICONS[kind];
  return (
    <Badge size="sm" tone={TONES[kind]} data-testid="event-kind" data-kind={kind}>
      <Icon name={icon} className="size-3.5" />
      {label}
    </Badge>
  );
}
