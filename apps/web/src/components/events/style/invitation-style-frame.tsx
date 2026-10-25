/**
 * An Invitation Style, applied (TASK-172 · `EVT-15`; PRD §12 q1272).
 *
 * One component every surface uses — the event page's header, the invitation
 * page, the editor's live preview — so a style looks the same everywhere it
 * is drawn. No client JavaScript: the colours are CSS variables, the font a
 * variable `next/font/local` declared, and the effect is CSS
 * (`globals.css` › "Invitation Style effects"), which a reduced-motion or
 * reduced-transparency preference switches off entirely.
 *
 * The text colour is the style's **computed** `foreground` — never chosen —
 * so the title and every line inside meet WCAG AA against the background.
 *
 * An animated poster is drawn through `<picture>`: the animated WebP for
 * people who have not asked for less motion, the still first frame for those
 * who have.
 */

import type { InvitationFont, InvitationPoster } from '@jeiger/contracts';

import { InvitationArtwork } from '@/components/events/style/invitation-art';

/** Each font's `next/font/local` variable (`app/layout.tsx`). */
export const INVITATION_FONT_VARIABLES: Record<InvitationFont, string> = {
  classic: 'var(--font-playfair)',
  modern: 'var(--font-sora)',
  friendly: 'var(--font-fredoka)',
  script: 'var(--font-pacifico)',
  typewriter: 'var(--font-jetbrains-mono)',
};

/** How many particles an effect draws. Few: it is decoration, not a show. */
const PARTICLES = 14;

export interface InvitationLook {
  readonly poster: InvitationPoster;
  readonly background: string;
  readonly accent: string;
  readonly foreground: string;
  readonly font: InvitationFont;
  readonly effect: string;
}

export function InvitationStyleFrame({
  look,
  children,
  className,
  posterLabel,
}: {
  readonly look: InvitationLook;
  readonly children: React.ReactNode;
  readonly className?: string;
  /** The `alt` of an uploaded poster; artwork is decorative. */
  readonly posterLabel: string;
}): React.JSX.Element {
  const style = {
    '--invite-bg': look.background,
    '--invite-fg': look.foreground,
    '--invite-accent': look.accent,
    '--invite-font': INVITATION_FONT_VARIABLES[look.font],
    backgroundColor: 'var(--invite-bg)',
    color: 'var(--invite-fg)',
  } as React.CSSProperties;

  return (
    <div
      className={`invitation-style relative isolate overflow-hidden rounded-2xl ${className ?? ''}`}
      style={style}
      data-testid="invitation-style"
      data-effect={look.effect}
      data-font={look.font}
    >
      {look.effect === 'none' ? null : (
        <div className={`invite-effect invite-effect-${look.effect}`} aria-hidden="true">
          {Array.from({ length: PARTICLES }, (_, index) => (
            <span key={index} style={{ '--i': index } as React.CSSProperties} />
          ))}
        </div>
      )}
      <div className="relative flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
        <Poster poster={look.poster} label={posterLabel} />
        <div className="flex min-w-0 flex-1 flex-col gap-2 [&_h1]:[font-family:var(--invite-font)] [&_h2]:[font-family:var(--invite-font)]">
          {children}
        </div>
      </div>
    </div>
  );
}

function Poster({
  poster,
  label,
}: {
  readonly poster: InvitationPoster;
  readonly label: string;
}): React.JSX.Element | null {
  const frame = 'aspect-square w-full max-w-48 shrink-0 overflow-hidden rounded-xl';
  if (poster.kind === 'none') return null;
  if (poster.kind === 'art') {
    return (
      <div className={`${frame} bg-[color-mix(in_oklab,var(--invite-fg)_8%,transparent)] p-3`}>
        <InvitationArtwork art={poster.art} className="size-full" />
      </div>
    );
  }
  return (
    <picture className={frame} data-testid="invitation-poster">
      {poster.animatedUrl === null ? null : (
        <source
          srcSet={poster.animatedUrl}
          type="image/webp"
          media="(prefers-reduced-motion: no-preference)"
        />
      )}
      <img src={poster.url} alt={label} className="size-full object-cover" />
    </picture>
  );
}
