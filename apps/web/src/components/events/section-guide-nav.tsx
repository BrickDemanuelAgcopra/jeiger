/**
 * The event form's section chips, each with a short guide that rolls down
 * beneath the row while the chip is pointed at or focused (owner, 2026-11-21:
 * "it's hard to fill out the form without guidance").
 *
 * CSS only (`group-hover`, `group-focus-within`), so it is a Server Component
 * and works with no script. The guide is the chip's `aria-describedby`, so a
 * screen reader hears it on focus although it is visually collapsed. Each panel
 * is positioned against the nav, not its chip, so it spans the row and never
 * runs off a phone's edge. The panel is a solid surface: it floats over glass
 * content (ADR-012 §6, a menu keeps a solid fill).
 */

import { Button } from '@jeiger/ui';

export interface SectionGuide {
  readonly id: string;
  readonly label: string;
  readonly steps: readonly string[];
}

export function SectionGuideNav({
  label,
  hint,
  sections,
}: {
  readonly label: string;
  readonly hint: string;
  readonly sections: readonly SectionGuide[];
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-foreground-muted">{hint}</p>
      <nav aria-label={label} className="relative flex flex-wrap gap-2">
        {sections.map((section) => {
          const guideId = `section-guide-${section.id}`;
          return (
            <div key={section.id} className="group" data-testid={`section-chip-${section.id}`}>
              {/* The kit's chips (TASK-117s PR-2): in-page jumps, so plain anchors. */}
              <Button asChild variant="secondary" size="sm">
                <a href={`#${section.id}`} aria-describedby={guideId}>
                  {section.label}
                </a>
              </Button>
              <div
                className="pointer-events-none invisible absolute inset-x-0 top-full z-30 grid grid-rows-[0fr] pt-2 opacity-0 transition-[grid-template-rows,opacity,visibility] duration-200 ease-out group-focus-within:pointer-events-auto group-focus-within:visible group-focus-within:grid-rows-[1fr] group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:visible group-hover:grid-rows-[1fr] group-hover:opacity-100 motion-reduce:transition-none"
                data-testid={`section-guide-${section.id}`}
              >
                <div className="min-h-0 overflow-hidden">
                  <div
                    id={guideId}
                    className="rounded-lg border border-border bg-surface p-4 text-sm shadow-lg"
                  >
                    <p className="type-label mb-2">{section.label}</p>
                    <ol className="list-decimal space-y-1.5 pl-5">
                      {section.steps.map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </nav>
    </div>
  );
}
