/**
 * One floor plan drawn to scale (P97c · `RST-2`; feature map §22 row 3).
 *
 * ## Drawn in the plan's own units
 *
 * A plan and its tables are integers in one grid (`FLOOR_PLAN_MAX_EXTENT`),
 * so the SVG's `viewBox` *is* the plan and every table sits at its stored
 * `x`, `y`, `width`, `height` and `rotation` — a two-top drawn half the size
 * of a four-top because it is. Strokes are `non-scaling-stroke`, so a room
 * measured in centimetres and one measured in feet both draw a readable line.
 *
 * ## A table is a link, not a button
 *
 * Choosing a table only changes what the page shows (`?table=`), which is a
 * navigation; the acts on it are forms in the panel beside the map. So the
 * map works with no script at all, each table is reachable by Tab with a name
 * that says everything the drawing does — status, covers, section, who is
 * sitting there, what it is set aside for — and nothing is conveyed by colour
 * alone. The list under the map says the same in text, for a screen reader
 * that skips graphics and for a phone too narrow to read a room.
 *
 * Server-rendered and holds no state: the page renders it for the server's
 * `now`, and a host who acts sees the floor re-read.
 */

import type { FloorPlan, RestaurantTable } from '@jeiger/contracts';
import { cn } from '@jeiger/ui';

import type { FloorTableView } from '@/lib/floor';

/** The fill for each physical status. Paired with words everywhere it is shown. */
const STATUS_FILL: Readonly<Record<RestaurantTable['status'], string>> = {
  available: 'fill-success-soft',
  seated: 'fill-uv-soft',
  cleaning: 'fill-warning-soft',
  blocked: 'fill-danger-soft',
};

export interface FloorMapCopy {
  readonly mapLabel: string;
  /** "Table {label}, {status}, seats {min} to {max}" and the rest, already worded per table. */
  readonly describe: (view: FloorTableView) => string;
  /** The short line under a table's label: "20:00", "Reserved". Empty for none. */
  readonly caption: (view: FloorTableView) => string;
}

export function FloorMap({
  plan,
  views,
  selectedTableId,
  tableHref,
  copy,
}: {
  readonly plan: FloorPlan;
  readonly views: readonly FloorTableView[];
  readonly selectedTableId: string | null;
  readonly tableHref: (tableId: string) => string;
  readonly copy: FloorMapCopy;
}): React.JSX.Element {
  return (
    <div className="space-y-4">
      {/*
        A figure named by its caption, rather than a `role` on the SVG: the
        drawing holds links, so it must not be one image, and the caption is
        what a screen reader announces on entering it.
      */}
      <figure className="m-0">
        <figcaption className="sr-only">{copy.mapLabel}</figcaption>
        <svg
          viewBox={`0 0 ${String(plan.width)} ${String(plan.height)}`}
          preserveAspectRatio="xMidYMid meet"
          className="block h-auto max-h-[70vh] w-full rounded-md border border-border bg-surface-sunken"
          data-testid="floor-map"
        >
          {views.map((view) => (
            <FloorTable
              key={view.table.id}
              view={view}
              selected={view.table.id === selectedTableId}
              href={tableHref(view.table.id)}
              copy={copy}
            />
          ))}
        </svg>
      </figure>

      <ul className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3" data-testid="floor-list">
        {views.map((view) => (
          <li key={view.table.id}>
            <a
              href={tableHref(view.table.id)}
              className={cn(
                'block rounded-md border px-3 py-2 underline-offset-2 hover:underline',
                view.table.id === selectedTableId ? 'border-ring' : 'border-border',
              )}
              data-testid="floor-list-table"
              data-table-label={view.table.label}
              data-status={view.table.status}
              aria-current={view.table.id === selectedTableId ? 'true' : undefined}
            >
              {copy.describe(view)}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FloorTable({
  view,
  selected,
  href,
  copy,
}: {
  readonly view: FloorTableView;
  readonly selected: boolean;
  readonly href: string;
  readonly copy: FloorMapCopy;
}): React.JSX.Element {
  const { table, section } = view;
  const cx = table.x + table.width / 2;
  const cy = table.y + table.height / 2;
  const fontSize = Math.max(1, Math.min(table.width, table.height) * 0.3);
  const caption = copy.caption(view);
  const shapeProps = {
    className: cn(
      STATUS_FILL[table.status],
      section === null ? 'stroke-border-strong' : undefined,
      selected ? 'stroke-ring' : undefined,
    ),
    // A section's colour is the business's own data, not a design token.
    style: section === null || selected ? undefined : { stroke: section.colour },
    strokeWidth: selected ? 4 : 2,
    vectorEffect: 'non-scaling-stroke' as const,
  };

  return (
    <a
      href={href}
      aria-label={copy.describe(view)}
      aria-current={selected ? 'true' : undefined}
      className="outline-none focus-visible:[&>*:first-child]:stroke-ring"
      data-testid="floor-table"
      data-table-label={table.label}
      data-status={table.status}
      data-reserved={view.bookings.current === null ? undefined : 'true'}
    >
      <g
        transform={
          table.rotation === 0
            ? undefined
            : `rotate(${String(table.rotation)} ${String(cx)} ${String(cy)})`
        }
      >
        {table.shape === 'round' ? (
          <ellipse cx={cx} cy={cy} rx={table.width / 2} ry={table.height / 2} {...shapeProps} />
        ) : (
          <rect
            x={table.x}
            y={table.y}
            width={table.width}
            height={table.height}
            rx={table.shape === 'booth' ? Math.min(table.width, table.height) * 0.25 : 0}
            {...shapeProps}
          />
        )}
      </g>
      <text
        x={cx}
        y={caption.length === 0 ? cy : cy - fontSize * 0.2}
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize={fontSize}
        className="pointer-events-none fill-foreground font-medium"
        aria-hidden="true"
      >
        {table.label}
      </text>
      {caption.length === 0 ? null : (
        <text
          x={cx}
          y={cy + fontSize * 0.75}
          textAnchor="middle"
          dominantBaseline="middle"
          fontSize={fontSize * 0.6}
          className="pointer-events-none fill-foreground-muted"
          aria-hidden="true"
        >
          {caption}
        </text>
      )}
    </a>
  );
}
