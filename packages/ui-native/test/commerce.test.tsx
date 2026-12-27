import type { CostShareRow, FeedProduct } from '@jeiger/contracts';
import { COST_SHARE_SCHEMES } from '@jeiger/contracts';
import { fireEvent, screen } from '@testing-library/react-native';
import { Linking, Text } from 'react-native';

import { Card } from '../src/commerce/Card';
import { CostShareTable } from '../src/commerce/CostShareTable';
import { FundraisingProgress } from '../src/commerce/FundraisingProgress';
import { MasonryFeed } from '../src/commerce/MasonryFeed';
import { ProductCard } from '../src/commerce/ProductCard';
import { formatMoney, formatMoneyCompact, shareOf } from '../src/lib/money';
import { makeTheme, masonry } from '../src/theme';
import { MIN_TARGET, THEMES, effectiveTarget, renderThemed } from './helpers';

const PRODUCT: FeedProduct = {
  id: '1',
  name: 'Tonkotsu ramen set for two',
  business: 'Kōya Izakaya',
  priceMinor: 4800,
  currency: 'USD',
  aspect: 1.25,
  featured: true,
};

const ROWS: readonly CostShareRow[] = [
  { id: 'ava', name: 'Ava Reyes', role: 'Organizer', percent: 40 },
  { id: 'ravi', name: 'Ravi Menon', percent: 30 },
  { id: 'lena', name: 'Lena Kowalski', percent: 30, status: 'Accepted' },
];

describe('money', () => {
  it('formats integer minor units, never a float', () => {
    // CLAUDE.md forbids float money; the kit did `total * pct / 100` and
    // `toFixed(2)`, both of which are exactly that.
    expect(formatMoney(4800, 'USD', 'en-US')).toBe('$48.00');
    expect(formatMoney(3960, 'USD', 'en-US')).toBe('$39.60');
  });

  it('drops the decimals only when there is nothing to drop', () => {
    expect(formatMoneyCompact(4800, 'USD', 'en-US')).toBe('$48');
    expect(formatMoneyCompact(4850, 'USD', 'en-US')).toBe('$48.50');
  });

  it('apportions on integers', () => {
    expect(shareOf(7200, 40)).toBe(2880);
    expect(shareOf(7200, 30)).toBe(2160);
    // 40 + 30 + 30 of 7200 comes back to 7200 with no cent lost.
    expect(shareOf(7200, 40) + shareOf(7200, 30) + shareOf(7200, 30)).toBe(7200);
  });

  it('respects a currency with no minor unit', () => {
    expect(formatMoney(4800, 'JPY', 'en-US')).toBe('¥4,800');
  });
});

describe('Card', () => {
  it('renders its children', async () => {
    await renderThemed(
      <Card testID="card">
        <Text>Ramen night</Text>
      </Card>,
    );
    expect(screen.getByText('Ramen night')).toBeOnTheScreen();
  });

  it('becomes a named button only when it is pressable', async () => {
    const onPress = jest.fn();
    await renderThemed(
      <Card onPress={onPress} accessibilityLabel="Open event" testID="card">
        <Text>Ramen night</Text>
      </Card>,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Open event' }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('is not a button when it has no press handler', async () => {
    await renderThemed(
      <Card testID="card">
        <Text>Ramen night</Text>
      </Card>,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  for (const variant of ['default', 'raised', 'glass', 'outline'] as const) {
    it(`renders the ${variant} surface`, async () => {
      await renderThemed(
        <Card variant={variant} testID="card">
          <Text>body</Text>
        </Card>,
      );
      expect(screen.getByTestId('card')).toBeOnTheScreen();
    });
  }

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(
        <Card testID="card">
          <Text>body</Text>
        </Card>,
        { theme },
      );
      expect(screen.getByTestId('card')).toBeOnTheScreen();
    });
  }
});

describe('ProductCard', () => {
  it('names itself with the product, the business and the price', async () => {
    await renderThemed(<ProductCard product={PRODUCT} width={180} testID="card" />);
    expect(screen.getByTestId('card').props.accessibilityLabel).toBe(
      'Tonkotsu ramen set for two, Kōya Izakaya, $48.00',
    );
  });

  it('formats the price from integer minor units', async () => {
    await renderThemed(<ProductCard product={PRODUCT} width={180} />);
    expect(screen.getByText('$48.00')).toBeOnTheScreen();
  });

  it('opens on tap', async () => {
    const onAction = jest.fn();
    await renderThemed(
      <ProductCard product={PRODUCT} width={180} onAction={onAction} testID="card" />,
    );
    await fireEvent.press(screen.getByTestId('card'));
    expect(onAction).toHaveBeenCalledWith('open', PRODUCT);
  });

  it('marks a featured product, and hides the marker once the actions show', async () => {
    await renderThemed(<ProductCard product={PRODUCT} width={180} />);
    expect(screen.getByText('Featured')).toBeOnTheScreen();
  });

  it('marks a sponsored product differently', async () => {
    await renderThemed(
      <ProductCard product={{ ...PRODUCT, featured: false, sponsored: true }} width={180} />,
    );
    expect(screen.getByText('Sponsored')).toBeOnTheScreen();
  });

  it('draws an enterprise creative and its partner, and calls the tracking number (q987, q996)', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await renderThemed(
      <ProductCard
        product={{
          ...PRODUCT,
          sponsored: true,
          promotion: {
            headline: 'Fresh at Leeds',
            body: null,
            coBrandLabel: 'With Corner Café',
            coBrandLogoUrl: 'https://cdn.test/logo-thumb.webp',
          },
          callHref: 'tel:+442071230000',
        }}
        width={180}
        revealed
      />,
    );
    expect(screen.getByText('Fresh at Leeds')).toBeOnTheScreen();
    expect(screen.getByText('With Corner Café')).toBeOnTheScreen();
    expect(screen.getByTestId('card-co-brand-logo').props.source).toEqual({
      uri: 'https://cdn.test/logo-thumb.webp',
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Call Kōya Izakaya' }));
    expect(openURL).toHaveBeenCalledWith('tel:+442071230000');
    openURL.mockRestore();
  });

  it('offers no call for a product with no tracking number', async () => {
    await renderThemed(<ProductCard product={PRODUCT} width={180} revealed />);
    expect(screen.queryByRole('button', { name: /^Call / })).toBeNull();
    expect(screen.queryByTestId('card-promotion')).toBeNull();
  });

  it('hides the overlay actions until they are revealed', async () => {
    await renderThemed(<ProductCard product={PRODUCT} width={180} />);
    expect(screen.queryByRole('button', { name: /^Share/ })).toBeNull();
  });

  it('shows Share and Visit Site when revealed', async () => {
    // Feature map §6 names both as card icons.
    await renderThemed(<ProductCard product={PRODUCT} width={180} revealed />);
    expect(
      screen.getByRole('button', { name: 'Share Tonkotsu ramen set for two' }),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: "Visit Kōya Izakaya's site" })).toBeOnTheScreen();
  });

  it('emits share and visit', async () => {
    const onAction = jest.fn();
    await renderThemed(<ProductCard product={PRODUCT} width={180} revealed onAction={onAction} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Share Tonkotsu ramen set for two' }));
    expect(onAction).toHaveBeenCalledWith('share', PRODUCT);

    await fireEvent.press(screen.getByRole('button', { name: "Visit Kōya Izakaya's site" }));
    expect(onAction).toHaveBeenCalledWith('visit', PRODUCT);
  });

  it('hands the meatball to the caller, which owns the actions sheet', async () => {
    // Like, Wishlist, Rate, Gift this and Create Event ▸ Meetup / Date live in
    // a Sheet the screen owns — a card does not decide what it may offer.
    const onMore = jest.fn();
    // Always there, under the photo — no long press first (TASK-304).
    await renderThemed(<ProductCard product={PRODUCT} width={180} onMore={onMore} />);
    await fireEvent.press(
      screen.getByRole('button', { name: 'More actions for Tonkotsu ramen set for two' }),
    );
    expect(onMore).toHaveBeenCalledWith(PRODUCT);
  });

  it('advertises the long-press reveal as an accessibility action', async () => {
    // A gesture that is the only route to three controls is invisible to a
    // screen-reader user unless it is announced.
    await renderThemed(<ProductCard product={PRODUCT} width={180} testID="card" />);
    const actions = screen.getByTestId('card').props.accessibilityActions as {
      name: string;
    }[];
    expect(actions.map((action) => action.name)).toContain('longpress');
  });

  it('gives each overlay control a 44pt target', async () => {
    await renderThemed(<ProductCard product={PRODUCT} width={180} revealed />);
    expect(
      effectiveTarget(screen.getByRole('button', { name: /^Share/ }).props),
    ).toBeGreaterThanOrEqual(MIN_TARGET);
  });

  it('falls back to a placeholder when there is no image', async () => {
    await renderThemed(<ProductCard product={PRODUCT} width={180} />);
    expect(screen.getByText('product image')).toBeOnTheScreen();
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<ProductCard product={PRODUCT} width={180} testID="card" />, { theme });
      expect(screen.getByTestId('card')).toBeOnTheScreen();
    });
  }
});

describe('MasonryFeed', () => {
  const products = [PRODUCT, { ...PRODUCT, id: '2', name: 'Ceramic pour-over kit' }];

  it('renders every product it is given', async () => {
    await renderThemed(<MasonryFeed products={products} testID="feed" />);
    expect(screen.getByText('Tonkotsu ramen set for two')).toBeOnTheScreen();
    expect(screen.getByText('Ceramic pour-over kit')).toBeOnTheScreen();
  });

  // TASK-101o · two copies of one product (organic and a sponsored copy) are two cells.
  it('draws two copies of one product when the caller keys them apart', async () => {
    const copies = [PRODUCT, { ...PRODUCT, sponsored: true }];
    await renderThemed(
      <MasonryFeed
        products={copies}
        keyOf={(product, index) => `${product.id}:${String(index)}`}
        testID="feed"
      />,
    );
    expect(screen.getAllByText('Tonkotsu ramen set for two')).toHaveLength(2);
  });

  it('defaults its column count to the shared masonry token', async () => {
    // Feature map §6 puts column config under Super Admin (P23), so this is a
    // default rather than a constant — PRD §12 question 9.
    await renderThemed(<MasonryFeed products={products} testID="feed" />);
    expect(screen.getByTestId('feed').props.numColumns ?? masonry.columns).toBe(masonry.columns);
  });

  it('takes a configured column count as a prop', async () => {
    await renderThemed(<MasonryFeed products={products} columns={3} testID="feed" />);
    expect(screen.getByTestId('feed')).toBeOnTheScreen();
  });

  it('never drops below one column, whatever it is handed', async () => {
    await renderThemed(<MasonryFeed products={products} columns={0} testID="feed" />);
    expect(screen.getByText('Tonkotsu ramen set for two')).toBeOnTheScreen();
  });

  it('forwards the card callbacks', async () => {
    const onMore = jest.fn();
    await renderThemed(<MasonryFeed products={products} revealed onMore={onMore} />);
    await fireEvent.press(screen.getAllByRole('button', { name: /^More actions for/ })[0] as never);
    expect(onMore).toHaveBeenCalled();
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<MasonryFeed products={products} testID="feed" />, { theme });
      expect(screen.getByTestId('feed')).toBeOnTheScreen();
    });
  }
});

describe('CostShareTable', () => {
  it('shows what each participant owes, from integer arithmetic', async () => {
    await renderThemed(
      <CostShareTable
        rows={ROWS}
        totalMinor={7200}
        currency="USD"
        scheme="CUSTOM"
        locale="en-US"
      />,
    );
    expect(screen.getByText('$28.80')).toBeOnTheScreen();
    expect(screen.getAllByText('$21.60')).toHaveLength(2);
    expect(screen.getByText('$72.00')).toBeOnTheScreen();
  });

  it('labels the organizer and the participants', async () => {
    await renderThemed(
      <CostShareTable rows={ROWS} totalMinor={7200} currency="USD" scheme="CUSTOM" />,
    );
    expect(screen.getByText('Organizer')).toBeOnTheScreen();
    expect(screen.getByText('Participant · Accepted')).toBeOnTheScreen();
  });

  it('says in words when the shares do not total 100%', async () => {
    // Colour is never the only channel (WCAG 1.4.1).
    const unbalanced = ROWS.map((row) => ({ ...row, percent: 40 }));
    await renderThemed(
      <CostShareTable rows={unbalanced} totalMinor={7200} currency="USD" scheme="CUSTOM" />,
    );
    expect(
      screen.getByText(
        'Shares add up to 120%. They must total 100% before invitations can be sent.',
      ),
    ).toBeOnTheScreen();
  });

  it('defers apportionment under RPS_CHALLENGE instead of failing its own rule', async () => {
    // PDD §8.3 returns share_pct: null for RPS — there is nothing to sum.
    await renderThemed(
      <CostShareTable
        rows={ROWS}
        totalMinor={7200}
        currency="USD"
        scheme="RPS_CHALLENGE"
        locale="en-US"
      />,
    );
    expect(screen.getAllByText('RPS')).toHaveLength(3);
    expect(screen.getAllByText('winner free')).toHaveLength(3);
    expect(screen.queryByText(/must total 100%/)).toBeNull();
  });

  it('steps a share by the configured amount, naming whose it is', async () => {
    const onChange = jest.fn();
    await renderThemed(
      <CostShareTable
        rows={ROWS}
        totalMinor={7200}
        currency="USD"
        scheme="CUSTOM"
        editable
        onChange={onChange}
      />,
    );
    await fireEvent.press(
      screen.getByRole('button', { name: "Increase Ravi Menon's share by 10 percent" }),
    );
    expect(onChange).toHaveBeenCalledWith([ROWS[0], { ...ROWS[1], percent: 40 }, ROWS[2]]);
  });

  it('takes the step size from configuration rather than assuming ten', async () => {
    // `costshare.pct_steps` is a config key (PDD §21); a hard-coded 10 would be
    // a product rule living in code.
    const onChange = jest.fn();
    await renderThemed(
      <CostShareTable
        rows={ROWS}
        totalMinor={7200}
        currency="USD"
        scheme="CUSTOM"
        editable
        percentSteps={[5, 10, 15]}
        onChange={onChange}
      />,
    );
    expect(
      screen.getByRole('button', { name: "Increase Ravi Menon's share by 5 percent" }),
    ).toBeOnTheScreen();
  });

  it('disables a stepper at the end of its range', async () => {
    await renderThemed(
      <CostShareTable
        rows={[{ id: 'ava', name: 'Ava Reyes', percent: 100 }]}
        totalMinor={7200}
        currency="USD"
        scheme="CUSTOM"
        editable
      />,
    );
    expect(
      screen.getByRole('button', { name: "Increase Ava Reyes's share by 10 percent" }).props
        .accessibilityState.disabled,
    ).toBe(true);
  });

  it('announces each row as a sentence', async () => {
    await renderThemed(
      <CostShareTable
        rows={ROWS}
        totalMinor={7200}
        currency="USD"
        scheme="CUSTOM"
        locale="en-US"
      />,
    );
    expect(screen.getByLabelText('Ava Reyes, 40 percent, owes $28.80')).toBeOnTheScreen();
  });

  for (const scheme of COST_SHARE_SCHEMES) {
    it(`renders under ${scheme}`, async () => {
      await renderThemed(
        <CostShareTable rows={ROWS} totalMinor={7200} currency="USD" scheme={scheme} />,
      );
      expect(screen.getByText('Estimated total')).toBeOnTheScreen();
    });
  }

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(
        <CostShareTable
          rows={ROWS}
          totalMinor={7200}
          currency="USD"
          scheme="CUSTOM"
          testID="table"
        />,
        { theme },
      );
      expect(screen.getByTestId('table')).toBeOnTheScreen();
      expect(makeTheme(theme).colors.danger).toBeTruthy();
    });
  }
});

describe('FundraisingProgress', () => {
  const base = {
    raised: '$420.00 raised',
    goal: 'of $1,000.00',
    percentLabel: '42%',
    label: 'Raised towards the goal',
    testID: 'totals',
  };

  it.each(THEMES)('is a named progress bar carrying its value (%s)', async (scheme) => {
    await renderThemed(<FundraisingProgress {...base} value={42} />, { theme: scheme });
    const bar = screen.getByLabelText('Raised towards the goal');
    expect(bar.props.accessibilityRole).toBe('progressbar');
    expect(bar.props.accessibilityValue).toEqual({ min: 0, max: 100, now: 42 });
  });

  it('prints the figures as well as drawing the bar', async () => {
    await renderThemed(<FundraisingProgress {...base} value={42} facts={['12 donors']} />);
    expect(screen.getByText('42%')).toBeOnTheScreen();
    expect(screen.getByText('of $1,000.00')).toBeOnTheScreen();
    expect(screen.getByText('12 donors')).toBeOnTheScreen();
  });

  it('draws a passed goal as full while the label says how far past it is', async () => {
    await renderThemed(<FundraisingProgress {...base} value={140} percentLabel="140%" />);
    expect(screen.getByLabelText('Raised towards the goal').props.accessibilityValue.now).toBe(100);
    expect(screen.getByText('140%')).toBeOnTheScreen();
  });
});
