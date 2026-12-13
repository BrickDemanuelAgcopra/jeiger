/**
 * The dashboard's permits (TASK-295 · `BIZ-12` D, PDD §8.15 D).
 *
 * Pins what the Permits section draws and what the file form sends: each kind
 * the type lists with Required/Optional and its chip (approved past its date is
 * Expired), a seller kind links to the business Permits page instead of a
 * form, a product kind files its fixed kind, the number, the date and every
 * uploaded proof id, and `permitFileOf` reads the form as the API's strict
 * schema does. The nav draws Permits on the listing's permission.
 */

import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import type { Permit, ProductPermitState } from '@jeiger/contracts';

vi.mock('@/actions/permit.actions', () => {
  const idle = vi.fn(async () => undefined);
  return { filePermitAction: idle, withdrawPermitAction: idle };
});

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import { PermitFileForm, ProductPermitsSection } from '@/components/permits/permit-forms';
import { nodeForSegment } from '@/lib/nav';
import {
  permitBoxOf,
  permitChipOf,
  permitFileOf,
  permitWithdrawable,
  PERMIT_PROOF_ACCEPT,
} from '@/lib/permit-form';

const BUSINESS = '00000000-0000-4000-8000-000000000001';
const PRODUCT = '00000000-0000-4000-8000-000000000002';
const PROOF = '00000000-0000-4000-8000-000000000003';
const TODAY = '2026-12-13';

const permit = (overrides: Partial<Permit> = {}): Permit => ({
  id: '00000000-0000-4000-8000-000000000010',
  level: 'product',
  businessId: BUSINESS,
  productId: PRODUCT,
  permitKind: 'fda_cpr',
  number: 'FR-123456',
  expiresOn: '2027-06-30',
  proofMediaIds: [PROOF],
  proofUrls: ['https://signed.invalid/proof?sig=x'],
  status: 'approved',
  note: null,
  reviewedAt: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-11-30T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

function draw(node: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale="en-PH" messages={messages} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
}

describe('the product editor’s Permits section', () => {
  const state: ProductPermitState = {
    requirements: [
      {
        permitKind: 'fda_cpr',
        level: 'product',
        required: true,
        permit: permit({ expiresOn: '2026-12-01' }),
        live: false,
      },
      { permitKind: 'fda_lto', level: 'business', required: true, permit: null, live: false },
    ],
    blocks: ['fda_lto', 'fda_cpr'],
  };

  it('draws each kind with Required, its chip, and what blocks publishing', () => {
    draw(
      <ProductPermitsSection
        businessId={BUSINESS}
        productId={PRODUCT}
        state={state}
        today={TODAY}
        sellerPermitsHref={`/b/${BUSINESS}/permits`}
        csrfField={null}
      />,
    );

    expect(screen.getByTestId('permit-blocks')).toHaveTextContent('FDA LTO, FDA CPR');
    const cpr = within(screen.getByTestId('permit-fda_cpr'));
    expect(cpr.getByText('Required')).toBeInTheDocument();
    expect(cpr.getByTestId('permit-chip')).toHaveTextContent('Expired');
    expect(cpr.getByText('FR-123456')).toBeInTheDocument();
    expect(cpr.getByRole('link', { name: 'Proof 1' })).toHaveAttribute(
      'href',
      'https://signed.invalid/proof?sig=x',
    );
    expect(cpr.getByTestId('permit-file-form')).toBeInTheDocument();

    // A seller kind is filed on the business, never on the product.
    const lto = within(screen.getByTestId('permit-fda_lto'));
    expect(lto.getByTestId('permit-chip')).toHaveTextContent('Not filed');
    expect(lto.getByRole('link', { name: 'Open the business Permits page' })).toHaveAttribute(
      'href',
      `/b/${BUSINESS}/permits`,
    );
    expect(lto.queryByTestId('permit-file-form')).toBeNull();
  });

  it('says so when the type lists no permit', () => {
    draw(
      <ProductPermitsSection
        businessId={BUSINESS}
        productId={PRODUCT}
        state={{ requirements: [], blocks: [] }}
        today={TODAY}
        sellerPermitsHref="/"
        csrfField={null}
      />,
    );
    expect(screen.getByText("This product's type needs no permit.")).toBeInTheDocument();
  });
});

describe('the file form', () => {
  it('sends a product kind as a fixed field, with the level and the product', () => {
    draw(
      <PermitFileForm
        businessId={BUSINESS}
        level="product"
        productId={PRODUCT}
        kinds={['fda_cpr']}
        csrfField={null}
      />,
    );
    const form = screen.getByTestId('permit-file-form') as HTMLFormElement;
    const data = new FormData(form);
    expect(data.get('permitKind')).toBe('fda_cpr');
    expect(data.get('level')).toBe('product');
    expect(data.get('productId')).toBe(PRODUCT);
    expect(screen.getByLabelText('Proof (photo or scan)')).toHaveAttribute('accept', 'image/*');
    expect(screen.getByTestId('permit-proofs')).toHaveTextContent('PDF files are not accepted');
  });

  it('offers the seller kinds as a choice on the business page', () => {
    draw(
      <PermitFileForm
        businessId={BUSINESS}
        level="business"
        kinds={['fda_lto', 'mayors_permit']}
        csrfField={null}
      />,
    );
    const choice = screen.getByLabelText('Permit');
    expect(
      within(choice)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['FDA LTO', "Mayor's permit"]);
    expect(
      new FormData(screen.getByTestId('permit-file-form') as HTMLFormElement).get('productId'),
    ).toBeNull();
  });
});

function formOf(entries: [string, string][]): FormData {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
}

describe('permitFileOf', () => {
  it('reads the boxes and every proof as the API’s strict schema does', () => {
    const parsed = permitFileOf(
      formOf([
        ['permitKind', 'fda_cpr'],
        ['number', ' FR-123456 '],
        ['expiresOn', '2027-06-30'],
        ['proofMediaIds', PROOF],
        ['businessId', BUSINESS],
      ]),
    );
    expect(parsed.success && parsed.data).toEqual({
      permitKind: 'fda_cpr',
      number: 'FR-123456',
      expiresOn: '2027-06-30',
      proofMediaIds: [PROOF],
    });
  });

  it('refuses no proof, a bad date and an empty number at their boxes', () => {
    const parsed = permitFileOf(
      formOf([
        ['permitKind', 'fda_cpr'],
        ['number', ''],
        ['expiresOn', '30/06/2027'],
      ]),
    );
    expect(parsed.success).toBe(false);
    const boxes = parsed.success
      ? []
      : parsed.error.issues.map((issue) => permitBoxOf(issue.path.map(String).join('.')));
    expect(boxes.toSorted()).toEqual(['expiresOn', 'number', 'proofMediaIds']);
  });
});

describe('the chips and the withdraw rule', () => {
  it('reads an approved permit past its date as expired, valid through its own day', () => {
    expect(permitChipOf(null, TODAY)).toBe('not_filed');
    expect(permitChipOf(permit({ expiresOn: TODAY }), TODAY)).toBe('approved');
    expect(permitChipOf(permit({ expiresOn: '2026-12-12' }), TODAY)).toBe('expired');
    expect(permitChipOf(permit({ status: 'reviewing' }), TODAY)).toBe('reviewing');
  });

  it('offers Withdraw for a permit under review or approved, as the API allows', () => {
    expect(permitWithdrawable(permit({ status: 'reviewing' }))).toBe(true);
    expect(permitWithdrawable(permit({ status: 'approved' }))).toBe(true);
    expect(permitWithdrawable(permit({ status: 'rejected' }))).toBe(false);
    expect(permitWithdrawable(permit({ status: 'cancelled' }))).toBe(false);
    expect(permitWithdrawable(null)).toBe(false);
  });

  it('accepts images only — the media pipeline has no PDF', () => {
    expect(PERMIT_PROOF_ACCEPT).toBe('image/*');
  });
});

describe('navigation and copy', () => {
  it('draws Permits on the listing’s permission', () => {
    expect(nodeForSegment('permits')).toMatchObject({
      permission: 'permission.business.edit',
      built: true,
    });
  });

  it('words every chip in both languages', () => {
    for (const catalogue of [messages, esMessages]) {
      expect(Object.keys(catalogue.permits.chips).toSorted()).toEqual(
        ['approved', 'cancelled', 'expired', 'not_filed', 'rejected', 'reviewing'].toSorted(),
      );
    }
  });
});
