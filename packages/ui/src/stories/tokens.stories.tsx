import type { Meta, StoryObj } from '@storybook/react-vite';
import { jeigerTokens } from '../tokens.js';

/**
 * The token sheets: the palette, the type scale and the depth ramp, rendered
 * from `jeigerTokens` rather than transcribed. A value that changes in
 * `packages/config/src/tailwind-preset.ts` changes here, which is the point —
 * a hand-written swatch sheet is a second source of truth that goes stale.
 */
const meta = {
  title: 'Foundations/Tokens',
  parameters: {
    docs: {
      description: {
        component:
          'Every colour, size and motion value in JEIGER, read live from `@jeiger/config/tailwind-preset`.',
      },
    },
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function Section({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="grid gap-3">
      <div>
        <h2 className="type-h3">{title}</h2>
        {note ? <p className="type-body-sm text-foreground-muted">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Swatch({ name, cssVar }: { name: string; cssVar: string }) {
  return (
    <div className="grid gap-1.5">
      <div
        className="h-14 rounded-sm border border-border"
        style={{ background: `var(${cssVar})` }}
      />
      <code className="type-label text-foreground-muted">{name}</code>
    </div>
  );
}

export const Palette: Story = {
  render: () => (
    <div className="grid gap-8">
      <Section
        title="Ramps"
        note="Two accents share one lightness and chroma and differ only by hue: Ember (42) is action, UV (290) is intelligence and system signal. Neutrals are warm-tinted, so black never reads as a flat neutral."
      >
        <div className="grid grid-cols-6 gap-3">
          {Object.keys(jeigerTokens.palette).map((name) => (
            <Swatch key={name} name={name} cssVar={`--color-${name}`} />
          ))}
        </div>
      </Section>

      <Section
        title="Semantic"
        note="What components actually name. Each resolves through the Super Admin override, then the theme value — switch the theme in the toolbar to see the second layer move."
      >
        <div className="grid grid-cols-6 gap-3">
          {Object.keys(jeigerTokens.semantic.dark).map((name) => (
            <Swatch key={name} name={name} cssVar={`--color-${name}`} />
          ))}
        </div>
      </Section>
    </div>
  ),
};

export const Typography: Story = {
  render: () => (
    <div className="grid gap-8">
      <Section
        title="Composite roles"
        note="Weight, size, leading, family and tracking are one decision, so they ship as one utility."
      >
        <div className="grid gap-4">
          {Object.keys(jeigerTokens.typeRoles).map((role) => (
            <div key={role} className="grid gap-1 border-b border-border pb-3">
              <code className="type-label text-foreground-subtle">type-{role}</code>
              <p className={`type-${role}`}>Find the thing. Make it an event.</p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Scale"
        note="Imported in px; emitted in rem so a reader's browser font size still scales the page (WCAG 1.4.4)."
      >
        <dl className="grid gap-2">
          {Object.entries(jeigerTokens.textScalePx).map(([name, px]) => (
            <div key={name} className="flex items-baseline gap-4 border-b border-border pb-2">
              <dt className="type-label w-24 shrink-0 text-foreground-subtle">
                text-{name} · {px}px
              </dt>
              <dd className={`text-${name} truncate`}>Ramen night before the late show</dd>
            </div>
          ))}
        </dl>
      </Section>
    </div>
  ),
};

export const Depth: Story = {
  render: () => (
    <div className="grid gap-8">
      <Section
        title="Shadows"
        note="Surfaces float in layered depth: a soft ambient shadow plus a hard one-pixel edge light."
      >
        <div className="grid grid-cols-5 gap-4">
          {['sm', 'md', 'lg', 'float'].map((name) => (
            <div
              key={name}
              className={`grid h-24 place-items-center rounded-card bg-surface inset-shadow-edge shadow-${name}`}
            >
              <code className="type-label text-foreground-muted">shadow-{name}</code>
            </div>
          ))}
          <div className="grid h-24 place-items-center rounded-card bg-surface shadow-glow-ember">
            <code className="type-label text-foreground-muted">glow-ember</code>
          </div>
        </div>
      </Section>

      <Section title="Radius" note="Generous by intent: buttons are pills, cards are 16px.">
        <div className="grid grid-cols-7 gap-3">
          {Object.keys(jeigerTokens.radius).map((name) => (
            <div key={name} className="grid gap-1.5">
              <div
                className={`h-14 border border-border-strong bg-surface-muted rounded-${name}`}
              />
              <code className="type-label text-foreground-muted">{name}</code>
            </div>
          ))}
        </div>
      </Section>
    </div>
  ),
};
