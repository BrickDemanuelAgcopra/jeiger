/**
 * `<CostShareForm>` — `EVT-7`'s selector as the organizer sees it (P52).
 *
 * The two acceptance properties, checked without a browser:
 *
 * 1. **The RPS Challenge hides every other cost input** (`CS-2`): no estimate,
 *    no override, no table.
 * 2. **A structured error lands in the row it names** (PDD §8.3): the server's
 *    `shares.<party>` message is inside that party's row and nowhere else, and
 *    a total that is not 100% — which names nobody — is under the table.
 *
 * The Server Action is replaced with a stub that answers what `setCostShare`
 * answers for the API's 400, so the test is about the form, not the network.
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CostShareSchemeOption, CostShareView } from '@jeiger/contracts';

import messages from '../../messages/en.json';

const setCostShare = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/actions/event.actions', () => ({
  setCostShare: (...args: unknown[]) => setCostShare(...args),
}));

const { CostShareForm } = await import('@/components/events/cost-share-form');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const SAM = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const ALEX = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';

function scheme(code: CostShareSchemeOption['code'], label: string): CostShareSchemeOption {
  return {
    id: `${EVENT.slice(0, -2)}${code.length.toString().padStart(2, '0')}`,
    eventType: code === 'RPS_CHALLENGE' || code === 'FIFTY_FIFTY' ? 'date' : 'meetup',
    code,
    label,
    position: 0,
    hidesCostInputs: code === 'RPS_CHALLENGE',
    takesPercentages: code === 'CUSTOM',
    partySize: null,
  };
}

function view(overrides: Partial<CostShareView> = {}): CostShareView {
  return {
    eventId: EVENT,
    eventType: 'meetup',
    state: 'Draft',
    scheme: null,
    estimate: {
      currency: 'GBP',
      computedMinor: 12_000,
      complete: true,
      overrideMinor: null,
      otherCostMinor: null,
      effectiveMinor: 12_000,
      lines: [],
    },
    rows: [
      {
        party: 'organizer',
        name: 'Organizer',
        role: 'organizer',
        status: null,
        pct: null,
        amountMinor: null,
      },
      {
        party: SAM,
        name: 'Sam',
        role: 'participant',
        status: 'Invited',
        pct: null,
        amountMinor: null,
      },
      {
        party: ALEX,
        name: 'Alex',
        role: 'participant',
        status: 'Invited',
        pct: null,
        amountMinor: null,
      },
    ],
    errors: [],
    inviteExpiresAt: null,
    maxRounds: null,
    pctSteps: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    plannedHeadcount: null,
    ...overrides,
  };
}

function renderForm(props: {
  view: CostShareView;
  schemes: CostShareSchemeOption[];
  eventType?: 'meetup' | 'date';
}) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CostShareForm
        csrf="token"
        eventId={EVENT}
        eventType={props.eventType ?? 'meetup'}
        view={props.view}
        schemes={props.schemes}
        locale="en-GB"
        locked={false}
      />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  setCostShare.mockReset();
});

describe('<CostShareForm>', () => {
  it('offers exactly the schemes the API sent', () => {
    renderForm({
      view: view(),
      schemes: [scheme('ORGANIZER_ALL', 'Organizer covers all'), scheme('CUSTOM', 'Custom %')],
    });
    const select = screen.getByLabelText('How is the cost shared?');
    const labels = within(select)
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(labels).toEqual(['Choose a scheme', 'Organizer covers all', 'Custom %']);
  });

  it('hides the estimate, the override and the table under the RPS Challenge (CS-2)', () => {
    renderForm({
      view: view({ eventType: 'date', rows: view().rows.slice(0, 2) }),
      schemes: [
        scheme('RPS_CHALLENGE', 'Rock-Paper-Scissors Challenge'),
        scheme('FIFTY_FIFTY', '50-50'),
      ],
      eventType: 'date',
    });
    const select = screen.getByLabelText('How is the cost shared?');

    fireEvent.change(select, { target: { value: 'FIFTY_FIFTY' } });
    expect(screen.getByTestId('cost-estimate')).toBeInTheDocument();
    expect(screen.getByTestId('cost-other')).toBeInTheDocument();
    expect(screen.getByTestId('apportionment-table')).toBeInTheDocument();

    fireEvent.change(select, { target: { value: 'RPS_CHALLENGE' } });
    expect(screen.getByTestId('rps-notice')).toBeInTheDocument();
    expect(screen.queryByTestId('cost-estimate')).toBeNull();
    expect(screen.queryByTestId('cost-other')).toBeNull();
    expect(screen.queryByTestId('apportionment-table')).toBeNull();
  });

  it('marks the row whose share is not a step, before and after the round trip', async () => {
    setCostShare.mockResolvedValue({
      ok: false,
      message: 'A share must be one of 10, 20, 30, 40, 50, 60, 70, 80, 90, 100%.',
      code: 'cost_share_invalid',
      fieldErrors: [
        {
          path: `shares.${SAM}`,
          code: 'not_in_steps',
          message: 'A share must be one of 10, 20, 30, 40, 50, 60, 70, 80, 90, 100%.',
        },
      ],
    });
    renderForm({ view: view({ scheme: 'CUSTOM' }), schemes: [scheme('CUSTOM', 'Custom %')] });

    fireEvent.change(screen.getByLabelText("Organizer's share in percent"), {
      target: { value: '30' },
    });
    fireEvent.change(screen.getByLabelText("Sam's share in percent"), { target: { value: '35' } });
    fireEvent.change(screen.getByLabelText("Alex's share in percent"), { target: { value: '35' } });

    // Live: Sam's and Alex's rows are marked, the organizer's is not.
    const samRow = screen.getByTestId(`share-row-${SAM}`);
    const organizerRow = screen.getByTestId('share-row-organizer');
    expect(within(samRow).getByRole('alert')).toHaveTextContent('A share must be one of');
    expect(within(organizerRow).queryByRole('alert')).toBeNull();
    expect(within(samRow).getByRole('spinbutton')).toHaveAttribute('aria-invalid', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Save cost sharing' }));
    await waitFor(() => expect(setCostShare).toHaveBeenCalledOnce());

    // After the answer: the server named Sam only, so only Sam's row carries it.
    await waitFor(() =>
      expect(within(screen.getByTestId(`share-row-${ALEX}`)).queryByRole('alert')).toBeNull(),
    );
    expect(within(screen.getByTestId(`share-row-${SAM}`)).getByRole('alert')).toHaveTextContent(
      'A share must be one of',
    );
    const form = setCostShare.mock.calls[0]?.[1] as FormData;
    expect(form.get(`pct:${SAM}`)).toBe('35');
    expect(form.get('scheme')).toBe('CUSTOM');
  });

  it('puts a total that is not 100% under the table, naming no row', () => {
    renderForm({ view: view({ scheme: 'CUSTOM' }), schemes: [scheme('CUSTOM', 'Custom %')] });
    fireEvent.change(screen.getByLabelText("Organizer's share in percent"), {
      target: { value: '30' },
    });
    fireEvent.change(screen.getByLabelText("Sam's share in percent"), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText("Alex's share in percent"), { target: { value: '30' } });

    expect(screen.getByTestId('share-errors')).toHaveTextContent('add up to 90%');
    expect(screen.getByTestId('share-sum')).toHaveTextContent('90%');
    for (const party of ['organizer', SAM, ALEX]) {
      expect(within(screen.getByTestId(`share-row-${party}`)).queryByRole('alert')).toBeNull();
    }
  });

  it('previews exact amounts once the shares add up', () => {
    renderForm({ view: view({ scheme: 'CUSTOM' }), schemes: [scheme('CUSTOM', 'Custom %')] });
    fireEvent.change(screen.getByLabelText("Organizer's share in percent"), {
      target: { value: '40' },
    });
    fireEvent.change(screen.getByLabelText("Sam's share in percent"), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText("Alex's share in percent"), { target: { value: '30' } });

    expect(screen.getByTestId('share-row-organizer')).toHaveTextContent('£48.00');
    expect(screen.getByTestId(`share-row-${SAM}`)).toHaveTextContent('£36.00');
    expect(screen.queryByTestId('share-errors')).toBeNull();
  });
});

describe('<CostShareForm> totals and shares as they change (TASK-230, PRD §12 q1343)', () => {
  const schemes = [
    scheme('EQUAL', 'Equal split'),
    scheme('ORGANIZER_ALL', 'Organizer covers all'),
    scheme('CUSTOM', 'Custom %'),
  ];
  const priced = view({
    estimate: {
      currency: 'GBP',
      computedMinor: 12_000,
      complete: true,
      overrideMinor: null,
      otherCostMinor: null,
      effectiveMinor: 12_000,
      lines: [
        {
          kind: 'venue',
          refId: EVENT,
          quantity: 3,
          unitMinor: null,
          subtotalMinor: 2_000,
          currency: 'GBP',
          excluded: null,
        },
        {
          kind: 'product',
          refId: SAM,
          quantity: 4,
          unitMinor: 2_500,
          subtotalMinor: 10_000,
          currency: 'GBP',
          excluded: null,
        },
      ],
    },
  });

  it('draws Equal split’s shares and amounts as soon as it is chosen, before Save', () => {
    renderForm({ view: priced, schemes });
    fireEvent.change(screen.getByLabelText('How is the cost shared?'), {
      target: { value: 'EQUAL' },
    });

    // £120.00 over three: 34% / 33% / 33%, the engine's own rounding.
    const organizer = screen.getByTestId('share-row-organizer');
    expect(organizer).toHaveTextContent('34%');
    expect(organizer).toHaveTextContent('£40.80');
    expect(screen.getByTestId(`share-row-${SAM}`)).toHaveTextContent('33%');
    expect(screen.getByTestId(`share-row-${SAM}`)).toHaveTextContent('£39.60');
    expect(screen.getByTestId(`share-row-${ALEX}`)).toHaveTextContent('£39.60');
  });

  it('shows the venue, the products and the other costs, and totals them as the box is typed', () => {
    renderForm({ view: { ...priced, scheme: 'EQUAL' }, schemes });
    expect(screen.getByTestId('estimate-venue')).toHaveTextContent('£20.00');
    expect(screen.getByTestId('estimate-products')).toHaveTextContent('£100.00');
    expect(screen.getByTestId('estimate-total')).toHaveTextContent('£120.00');

    fireEvent.change(screen.getByLabelText(/^Other costs/u), { target: { value: '30' } });

    expect(screen.getByTestId('estimate-other')).toHaveTextContent('£30.00');
    expect(screen.getByTestId('estimate-total')).toHaveTextContent('£150.00');
    expect(screen.getByTestId('share-row-organizer')).toHaveTextContent('£51.00');
    expect(screen.getByTestId(`share-row-${SAM}`)).toHaveTextContent('£49.50');
  });

  it('moves every share to the organizer under Organizer covers all', () => {
    renderForm({ view: priced, schemes });
    fireEvent.change(screen.getByLabelText('How is the cost shared?'), {
      target: { value: 'ORGANIZER_ALL' },
    });
    expect(screen.getByTestId('share-row-organizer')).toHaveTextContent('£120.00');
    expect(screen.getByTestId(`share-row-${SAM}`)).toHaveTextContent('£0.00');
  });

  it('starts from the saved other costs and says when the box cannot be read', () => {
    renderForm({
      view: {
        ...priced,
        scheme: 'EQUAL',
        estimate: { ...priced.estimate, otherCostMinor: 1_550, effectiveMinor: 13_550 },
      },
      schemes,
    });
    const box = screen.getByLabelText(/^Other costs/u);
    expect(box).toHaveValue('15.50');
    expect(screen.getByTestId('estimate-total')).toHaveTextContent('£135.50');

    fireEvent.change(box, { target: { value: '12.345' } });
    expect(box).toHaveAccessibleDescription(/Enter an amount/u);
  });

  it('names the box the way setCostShare reads it', () => {
    renderForm({ view: { ...priced, scheme: 'EQUAL' }, schemes });
    expect(screen.getByLabelText(/^Other costs/u)).toHaveAttribute('name', 'otherCost');
  });
});

describe('<CostShareForm> before anybody is invited (TASK-143, PRD §12 q1237)', () => {
  const equal = [scheme('EQUAL', 'Equal split'), scheme('ORGANIZER_ALL', 'Organizer covers all')];

  it('offers a planned headcount under Equal and says what it comes to per person as it is typed', () => {
    renderForm({ view: view({ scheme: 'EQUAL' }), schemes: equal });
    const box = screen.getByTestId('planned-headcount');
    expect(screen.queryByTestId('per-person-estimate')).toBeNull();

    fireEvent.change(box, { target: { value: '3' } });
    // £120.00 over three: 34% / 33% / 33%, the rounding Send bills by.
    expect(screen.getByTestId('per-person-estimate').textContent).toBe(
      'About £39.60 each for 3 people; your share is £40.80.',
    );

    fireEvent.change(box, { target: { value: '1' } });
    expect(screen.queryByTestId('per-person-estimate')).toBeNull();
  });

  it('starts from the saved headcount', () => {
    renderForm({ view: view({ scheme: 'EQUAL', plannedHeadcount: 4 }), schemes: equal });
    expect(screen.getByTestId('planned-headcount')).toHaveValue(4);
    expect(screen.getByTestId('per-person-estimate').textContent).toBe(
      'About £30.00 each for 4 people; your share is £30.00.',
    );
  });

  it('draws no headcount for Custom', () => {
    renderForm({ view: view({ scheme: 'CUSTOM' }), schemes: [scheme('CUSTOM', 'Custom %')] });
    expect(screen.queryByTestId('planned-headcount')).toBeNull();
  });

  it('shows the engine’s sentence when the list is the problem, under the form', async () => {
    setCostShare.mockResolvedValue({
      ok: false,
      message: 'The cost share could not be saved.',
      code: 'cost_share_invalid',
      fieldErrors: [
        {
          path: 'participants',
          code: 'party_count',
          message: 'Add at least one participant to share the cost with.',
        },
      ],
    });
    renderForm({ view: view({ scheme: 'CUSTOM' }), schemes: [scheme('CUSTOM', 'Custom %')] });
    fireEvent.click(screen.getByRole('button', { name: messages.events.costShare.save }));

    await waitFor(() =>
      expect(screen.getByTestId('share-errors').textContent).toContain(
        'Add at least one participant to share the cost with.',
      ),
    );
  });
});
