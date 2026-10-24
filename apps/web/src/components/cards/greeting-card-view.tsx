/**
 * A greeting card as it is drawn (TASK-176 · `EVT-17`): the Invitation Style
 * frame — artwork, colours with the computed text colour, the font, the
 * effect (off under reduced motion) — and the message with its names.
 */

import type { GreetingCardPublic } from '@jeiger/contracts';

import { InvitationStyleFrame } from '@/components/events/style/invitation-style-frame';

export function GreetingCardView({
  card,
  labels,
}: {
  readonly card: GreetingCardPublic;
  readonly labels: {
    readonly to: (name: string) => string;
    readonly from: (name: string) => string;
  };
}): React.JSX.Element {
  return (
    <InvitationStyleFrame
      look={{
        poster: card.art === null ? { kind: 'none' } : { kind: 'art', art: card.art },
        background: card.background,
        accent: card.accent,
        foreground: card.foreground,
        font: card.font,
        effect: card.effect,
      }}
      posterLabel=""
      className="min-h-64"
    >
      <article className="flex flex-col gap-3" data-testid="greeting-card">
        {card.toName === null ? null : <h2 className="type-h2">{labels.to(card.toName)}</h2>}
        <p className="whitespace-pre-line text-lg leading-relaxed">{card.message}</p>
        {card.fromName === null ? null : <p className="type-title">{labels.from(card.fromName)}</p>}
      </article>
    </InvitationStyleFrame>
  );
}
