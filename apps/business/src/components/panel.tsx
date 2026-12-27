/**
 * The dashboard's layout primitives.
 *
 * Every screen is the same shape — a titled panel holding a table, a form or an
 * explanation — so the shape is one component rather than a dozen near-identical
 * `<section>` blocks. `@jeiger/ui`'s `Card` is the visual base; these add the
 * heading structure, which is an accessibility concern rather than a visual
 * one: a screen reader navigates this dashboard by heading, and a panel whose
 * title is a `<div>` is a panel nobody can jump to.
 *
 * `ReadNotice` is the other half of `lib/server/read.ts`'s posture: a panel that
 * could not be read says which of the three things went wrong, instead of
 * rendering an empty table that reads as "there is nothing here".
 */

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@jeiger/ui';

import { readFailureMessage, type ReadFailure } from '@/lib/read-failure';

export function Panel({
  title,
  description,
  actions,
  children,
}: {
  readonly title: string;
  readonly description?: React.ReactNode;
  /** Controls that belong to the panel as a whole, shown beside its title. */
  readonly actions?: React.ReactNode;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    /*
     * Glass over the canvas (TASK-117u), in the page's flow, so the kit's
     * glass carries no backdrop blur (TASK-117u4). A panel drawn inside another panel
     * drops back to the outline depth — glass inside glass blurs what is
     * already blurred and stacks two tints — which is what the `in-data-glass`
     * classes do, keyed on the outer panel's `data-glass`.
     */
    <Card
      variant="glass"
      data-glass=""
      className="overflow-hidden in-data-glass:bg-transparent in-data-glass:bg-none in-data-glass:shadow-none in-data-glass:inset-shadow-none in-data-glass:[border-image-source:none] in-data-glass:outline-none in-data-glass:before:hidden"
    >
      <CardHeader className="flex flex-row items-start justify-between gap-4 max-md:flex-col max-md:p-4 max-md:pb-0">
        <div className="min-w-0">
          <CardTitle>{title}</CardTitle>
          {description === undefined ? null : <CardDescription>{description}</CardDescription>}
        </div>
        {actions === undefined ? null : <div className="max-w-full md:shrink-0">{actions}</div>}
      </CardHeader>
      <CardContent className="max-md:p-4 max-md:pt-0">{children}</CardContent>
    </Card>
  );
}

/** A page's own heading block. One `<h1>` per screen, which is the rule. */
export function PageHeader({
  title,
  description,
  actions,
}: {
  readonly title: string;
  readonly description?: React.ReactNode;
  readonly actions?: React.ReactNode;
}): React.JSX.Element {
  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0 space-y-1">
        <h1 className="type-h2">{title}</h1>
        {description === undefined ? null : (
          <p className="max-w-3xl text-sm text-foreground-muted">{description}</p>
        )}
      </div>
      {actions === undefined ? null : <div className="max-w-full md:shrink-0">{actions}</div>}
    </header>
  );
}

/**
 * Why a panel has nothing to show.
 *
 * `<output>` rather than `role="alert"`: an `output` element carries an
 * implicit polite live region, so a refused panel is announced without
 * interrupting — and interrupting a screen reader for every section an operator
 * is not entitled to see would make the console unusable for exactly the roles
 * that see the fewest sections.
 */
export function ReadNotice({ reason }: { readonly reason: ReadFailure }): React.JSX.Element {
  return (
    <output className="block text-sm text-foreground-muted">{readFailureMessage(reason)}</output>
  );
}

/** Nothing is wrong; there is simply nothing here. A different sentence. */
export function EmptyNotice({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return <output className="block text-sm text-foreground-muted">{children}</output>;
}

/**
 * A wide table that scrolls inside itself.
 *
 * Every table in this console has more columns than a laptop is wide. Wrapping
 * them rather than letting the page scroll horizontally keeps the sidebar and
 * the impersonation banner where they are — a banner that scrolls off while
 * somebody reads a wide table is a banner that stops doing its job.
 */
export function TableScroll({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return <div className="-mx-2 overflow-x-auto px-2">{children}</div>;
}
