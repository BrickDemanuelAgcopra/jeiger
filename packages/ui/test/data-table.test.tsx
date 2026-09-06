import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  DataTable,
  createColumnHelper,
  tableFeatures,
  useTable,
} from '../src/components/data-table.js';

interface Participant {
  name: string;
  sharePct: number;
}

// TanStack Table v9 registers features statically; an empty set is the minimum
// a table needs, and `getRowModel()` still works because the core row model is
// always present.
const features = tableFeatures({});
const helper = createColumnHelper<typeof features, Participant>();

const columns = helper.columns([
  helper.accessor('name', { header: 'Participant' }),
  helper.accessor('sharePct', { header: 'Share', cell: (info) => `${info.getValue()}%` }),
]);

function ParticipantTable({ data }: { data: Participant[] }) {
  const table = useTable({ features, columns, data });
  return <DataTable table={table} caption="Event participants" />;
}

describe('DataTable', () => {
  const data: Participant[] = [
    { name: 'Ada', sharePct: 60 },
    { name: 'Grace', sharePct: 40 },
  ];

  it('renders a table with the caption as its accessible name', () => {
    render(<ParticipantTable data={data} />);
    expect(screen.getByRole('table', { name: 'Event participants' })).toBeInTheDocument();
  });

  it('renders one column header per column, scoped to the column', () => {
    render(<ParticipantTable data={data} />);
    const headers = screen.getAllByRole('columnheader');
    expect(headers.map((header) => header.textContent)).toEqual(['Participant', 'Share']);
    for (const header of headers) expect(header).toHaveAttribute('scope', 'col');
  });

  it('renders a row per record and runs each column cell renderer', () => {
    render(<ParticipantTable data={data} />);
    const rows = screen.getAllByRole('row');
    // One header row plus one row per record.
    expect(rows).toHaveLength(3);
    expect(within(rows[1] as HTMLElement).getByText('Ada')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('60%')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('40%')).toBeInTheDocument();
  });

  it('spans the empty message across every column', () => {
    render(<ParticipantTable data={[]} />);
    const cell = screen.getByRole('cell', { name: 'No results.' });
    expect(cell).toHaveAttribute('colspan', '2');
  });
});
