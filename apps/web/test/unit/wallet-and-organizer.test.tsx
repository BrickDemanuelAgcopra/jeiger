/**
 * TASK-094b · the wallet, organizer verification and the deletion screen's
 * store notice (`PAY-1`, `PAY-2`, `VER-2`; PRD §12 q436, q498).
 *
 * - The wallet's outcomes are a closed list and the purchase answer decides
 *   the next step for **every** status the API can send: a declined charge
 *   is never drawn as a success, and a client secret always goes to Elements.
 * - The idempotency key belongs to the decision: a retry of one pack and card
 *   reuses it, choosing another card mints a new one (P56).
 * - Organizer documents are uploaded once per choice of files and re-sent on
 *   a refused submit, and the picker's limit is the submit schema's.
 * - A store subscriber is told to cancel in the store, with that store's own
 *   link; an account no store bills is told nothing; an unread list says the
 *   general sentence rather than "nothing to cancel".
 * - Every catalogue value the screens draw has copy in both languages.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONSUMABLE_KINDS,
  OrganizerVerificationSubmitSchema,
  VERIFICATION_STATUSES,
  WALLET_LEDGER_REASONS,
  WALLET_LOT_SOURCES,
  storeManageUrl,
  type PaymentMethod,
  type PricedConsumableSku,
  type WalletPurchaseResult,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const buyPack = vi.fn();
const submitOrganizerVerification = vi.fn();
const uploadMedia = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/actions/wallet.actions', () => ({
  buyPack: (...args: unknown[]) => buyPack(...args),
}));
vi.mock('@/actions/verification.actions', () => ({
  submitOrganizerVerification: (...args: unknown[]) => submitOrganizerVerification(...args),
}));
vi.mock('@/actions/account.actions', () => ({
  deleteAccount: vi.fn(),
  requestImmediateErasure: vi.fn(),
}));
vi.mock('@/lib/client/upload-media', () => ({
  uploadMedia: (...args: unknown[]) => uploadMedia(...args),
}));

const { PackCheckout } = await import('@/components/wallet/wallet-checkout');
const { OrganizerVerificationForm } =
  await import('@/components/settings/organizer-verification-panel');
const { DangerZone } = await import('@/components/settings/danger-zone');
import { ORGANIZER_DOCUMENTS_MAX } from '@/lib/organizer-verification-view';
import {
  packsByKind,
  preferredMethodOf,
  purchaseNextOf,
  WALLET_OUTCOMES,
  walletOutcomeOf,
  walletPath,
} from '@/lib/wallet-view';

afterEach(() => {
  cleanup();
  buyPack.mockReset();
  submitOrganizerVerification.mockReset();
  uploadMedia.mockReset();
});

function withIntl(node: React.ReactNode): React.JSX.Element {
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      {node}
    </NextIntlClientProvider>
  );
}

function sku(over: Partial<PricedConsumableSku> = {}): PricedConsumableSku {
  return {
    code: 'superswipe-5',
    kind: 'superswipe',
    quantity: 5,
    expiryDays: 90,
    boost: null,
    currency: 'GBP',
    amount: 499,
    ...over,
  };
}

function method(over: Partial<PaymentMethod> = {}): PaymentMethod {
  return {
    id: '0f8fad5b-d9cb-469f-a165-70867728950e',
    kind: 'card',
    brand: 'visa',
    last4: '4242',
    expMonth: 12,
    expYear: 2030,
    isDefault: false,
    createdAt: '2026-09-01T10:00:00.000Z',
    ...over,
  };
}

function purchase(status: WalletPurchaseResult['status'], clientSecret: string | null = null) {
  return { transactionId: method().id, status, clientSecret, sku: sku() } as const;
}

describe('the wallet’s pure rules', () => {
  it('reads only its own outcomes from the address bar', () => {
    for (const outcome of WALLET_OUTCOMES) {
      expect(walletOutcomeOf(outcome)).toBe(outcome);
      expect(walletPath(outcome)).toBe(`/settings/wallet?done=${outcome}`);
    }
    expect(walletOutcomeOf('<script>')).toBeUndefined();
    expect(walletOutcomeOf(['purchased'])).toBeUndefined();
    expect(walletOutcomeOf(undefined)).toBeUndefined();
  });

  it('decides the next step for every status the purchase can answer', () => {
    expect(purchaseNextOf(purchase('succeeded'))).toEqual({ next: 'done', outcome: 'purchased' });
    expect(purchaseNextOf(purchase('succeeded', 'pi_secret'))).toEqual({
      next: 'done',
      outcome: 'purchased',
    });
    for (const status of ['failed', 'cancelled'] as const) {
      expect(purchaseNextOf(purchase(status, 'pi_secret'))).toEqual({ next: 'refused' });
    }
    for (const status of ['pending', 'requires_action'] as const) {
      expect(purchaseNextOf(purchase(status, 'pi_secret'))).toEqual({
        next: 'confirm',
        clientSecret: 'pi_secret',
      });
      expect(purchaseNextOf(purchase(status))).toEqual({ next: 'done', outcome: 'pending' });
    }
  });

  it('groups packs by kind in catalogue order and leaves out a kind with none', () => {
    const groups = packsByKind([
      sku({ code: 'note-10', kind: 'note', quantity: 10 }),
      sku({ code: 'superswipe-15', quantity: 15 }),
      sku({ code: 'superswipe-5', quantity: 5 }),
    ]);
    expect(groups.map((group) => group.kind)).toEqual(['superswipe', 'note']);
    expect(groups[0]?.packs.map((pack) => pack.code)).toEqual(['superswipe-5', 'superswipe-15']);
  });

  it('offers the default card first, else the newest', () => {
    const older = method({ id: '1b4e28ba-2fa1-41d2-883f-0016d3cca427' });
    const newer = method({ createdAt: '2026-09-20T10:00:00.000Z' });
    expect(preferredMethodOf([older, newer])).toBe(newer);
    const chosen = method({ id: '6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b', isDefault: true });
    expect(preferredMethodOf([newer, chosen, older])).toBe(chosen);
    expect(preferredMethodOf([])).toBeUndefined();
  });
});

describe('PackCheckout', () => {
  const props = { sku: sku(), price: '£4.99', csrf: 'csrf', publishableKey: undefined } as const;

  it('offers the saved card and a new one, and keeps the key across a retry', async () => {
    buyPack.mockResolvedValue({ ok: false, message: 'Your card was declined.', fieldErrors: [] });
    render(withIntl(<PackCheckout {...props} methods={[method()]} />));

    const select = screen.getByLabelText('Pay with');
    expect(screen.getByRole('option', { name: 'visa ending 4242' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'A new card' })).toBeInTheDocument();

    const buy = screen.getByRole('button', { name: 'Buy 5 for £4.99' });
    await act(async () => fireEvent.click(buy));
    await waitFor(() => expect(buyPack).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Your card was declined.')).toBeInTheDocument();
    // A declined card keeps the choice (P88e).
    expect(select).toHaveValue(method().id);

    await act(async () => fireEvent.click(buy));
    await waitFor(() => expect(buyPack).toHaveBeenCalledTimes(2));

    fireEvent.change(select, { target: { value: 'new' } });
    await act(async () => fireEvent.click(buy));
    await waitFor(() => expect(buyPack).toHaveBeenCalledTimes(3));

    const forms = buyPack.mock.calls.map((call) => call[1] as FormData);
    const keys = forms.map((form) => form.get('idempotencyKey'));
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
    expect(forms[0]?.get('sku')).toBe('superswipe-5');
    expect(forms[0]?.get('paymentMethodId')).toBe(method().id);
    expect(forms[2]?.get('paymentMethodId')).toBe('new');
  });

  it('asks for a new card when none is saved, and says so when Stripe is not configured', async () => {
    buyPack.mockResolvedValue({ ok: true, data: purchase('requires_action', 'pi_secret') });
    render(withIntl(<PackCheckout {...props} methods={[]} />));
    expect(screen.queryByLabelText('Pay with')).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Buy 5/u })));
    expect(await screen.findByTestId('wallet-no-stripe')).toHaveTextContent(
      'Card payments are not available here yet.',
    );
    expect((buyPack.mock.calls[0]?.[1] as FormData).get('paymentMethodId')).toBe('new');
  });
});

describe('OrganizerVerificationForm', () => {
  const USER = '00000000-0000-4000-8000-0000000000aa';

  function choose(files: File[]): void {
    const input = screen.getByLabelText('Documents');
    fireEvent.change(input, { target: { files } });
  }

  it('asks for a file before anything is uploaded', async () => {
    render(withIntl(<OrganizerVerificationForm userId={USER} csrf="csrf" />));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send for review' })));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose at least one photo or scan.');
    expect(uploadMedia).not.toHaveBeenCalled();
    expect(submitOrganizerVerification).not.toHaveBeenCalled();
  });

  it('uploads each file as the account’s own verification media, once per choice', async () => {
    uploadMedia
      .mockResolvedValueOnce({ ok: true, id: 'media-1', status: 'pending' })
      .mockResolvedValueOnce({ ok: true, id: 'media-2', status: 'pending' });
    submitOrganizerVerification.mockResolvedValue({
      ok: false,
      message: 'A verification of that kind is already awaiting review.',
      fieldErrors: [],
    });
    render(withIntl(<OrganizerVerificationForm userId={USER} csrf="csrf" />));
    choose([
      new File(['a'], 'certificate.jpg', { type: 'image/jpeg' }),
      new File(['b'], 'id.png', { type: 'image/png' }),
    ]);
    fireEvent.change(screen.getByLabelText(/Registration or charity number/u), {
      target: { value: 'CH-1234' },
    });

    const submit = screen.getByRole('button', { name: 'Send for review' });
    await act(async () => fireEvent.click(submit));
    await waitFor(() => expect(submitOrganizerVerification).toHaveBeenCalledTimes(1));
    expect(uploadMedia).toHaveBeenCalledTimes(2);
    expect(uploadMedia.mock.calls[0]?.[0]).toMatchObject({
      ownerType: 'verification',
      ownerId: USER,
    });
    const sent = submitOrganizerVerification.mock.calls[0]?.[1] as FormData;
    expect(sent.getAll('documentMediaId')).toEqual(['media-1', 'media-2']);
    expect(sent.get('reference')).toBe('CH-1234');
    expect(sent.get('documents')).toBeNull();

    // The refusal keeps what was typed, and a retry re-sends the same uploads.
    expect(screen.getByLabelText(/Registration or charity number/u)).toHaveValue('CH-1234');
    await act(async () => fireEvent.click(submit));
    await waitFor(() => expect(submitOrganizerVerification).toHaveBeenCalledTimes(2));
    expect(uploadMedia).toHaveBeenCalledTimes(2);
  });

  it('refuses more files than one request carries, and that limit is the schema’s', async () => {
    const ids = Array.from(
      { length: ORGANIZER_DOCUMENTS_MAX + 1 },
      (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    );
    expect(
      OrganizerVerificationSubmitSchema.safeParse({
        documentMediaIds: ids.slice(0, ORGANIZER_DOCUMENTS_MAX),
      }).success,
    ).toBe(true);
    expect(OrganizerVerificationSubmitSchema.safeParse({ documentMediaIds: ids }).success).toBe(
      false,
    );

    render(withIntl(<OrganizerVerificationForm userId={USER} csrf="csrf" />));
    choose(ids.map((id) => new File(['x'], `${id}.jpg`, { type: 'image/jpeg' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send for review' })));
    expect(screen.getByRole('alert')).toHaveTextContent(
      `Choose at most ${ORGANIZER_DOCUMENTS_MAX} files.`,
    );
    expect(uploadMedia).not.toHaveBeenCalled();
  });
});

describe('the deletion screen’s store notice (q498)', () => {
  it('names each store still billing, with that store’s own link', () => {
    render(withIntl(<DangerZone csrf="csrf" hasPassword stores={['apple']} />));
    const notice = screen.getByTestId('danger-store-notice');
    expect(notice).toHaveTextContent('Deleting your account does not cancel it');
    const link = screen.getByRole('link', { name: 'Manage App Store subscriptions' });
    expect(link).toHaveAttribute('href', storeManageUrl('apple'));
    expect(screen.queryByRole('link', { name: /Google Play/u })).toBeNull();
  });

  it('says nothing to an account no store bills', () => {
    render(withIntl(<DangerZone csrf="csrf" hasPassword stores={[]} />));
    expect(screen.queryByTestId('danger-store-notice')).toBeNull();
  });

  it('says the general sentence with both links when the subscriptions were unread', () => {
    render(withIntl(<DangerZone csrf="csrf" hasPassword stores={null} />));
    expect(screen.getByTestId('danger-store-notice')).toHaveTextContent(
      'If you subscribe through an app store',
    );
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });
});

describe('copy for every catalogue value, in both languages', () => {
  for (const [lang, messages] of [
    ['en', en],
    ['es', es],
  ] as const) {
    it(lang, () => {
      for (const kind of CONSUMABLE_KINDS) expect(messages.wallet.kinds[kind]).toBeTruthy();
      for (const reason of WALLET_LEDGER_REASONS) {
        expect(messages.wallet.history.reason[reason]).toBeTruthy();
      }
      for (const source of WALLET_LOT_SOURCES)
        expect(messages.wallet.lots.source[source]).toBeTruthy();
      for (const outcome of WALLET_OUTCOMES) expect(messages.wallet.outcome[outcome]).toBeTruthy();
      const organizer = messages.settings.organizerVerification;
      for (const status of VERIFICATION_STATUSES) {
        expect(organizer.status[status]).toBeTruthy();
        expect(organizer.standing[status]).toBeTruthy();
      }
      expect(organizer.standing.none).toBeTruthy();
      for (const store of ['apple', 'google'] as const) {
        expect(messages.settings.danger.store.manage[store]).toBeTruthy();
      }
    });
  }
});
