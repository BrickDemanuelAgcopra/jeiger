import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { BusinessCard } from '../components/business-card.js';
import { Button } from '../components/button.js';
import { FilterBar } from '../components/filter-bar.js';
import { MasonryGrid } from '../components/masonry-grid.js';
import { ProductCard, type ProductCardAction } from '../components/product-card.js';
import { SearchBar } from '../components/search-bar.js';
import { filters, products, venues } from '../fixtures/consumer-kit.js';

/**
 * The home feed surfaces (feature map §5 Search, §6 Masonry, §9 Business
 * result cards).
 */
const meta = {
  title: 'Feed/Discovery',
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const ProductCards: Story = {
  render: function ProductCardsStory() {
    const [last, setLast] = useState<ProductCardAction | null>(null);
    const [liked, setLiked] = useState<ReadonlySet<string>>(new Set());

    return (
      <div className="grid gap-4">
        <p className="type-caption text-foreground-muted" aria-live="polite">
          {last ? `Last action: ${last}` : 'Hover or tab into a card to reveal its actions.'}
        </p>
        <MasonryGrid columns={4} className="max-w-app">
          {products.slice(0, 8).map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              liked={liked.has(product.id)}
              onAction={(action) => {
                setLast(action);
                if (action === 'like') {
                  setLiked((current) => {
                    const next = new Set(current);
                    if (next.has(product.id)) next.delete(product.id);
                    else next.add(product.id);
                    return next;
                  });
                }
              }}
            />
          ))}
        </MasonryGrid>
      </div>
    );
  },
};

/**
 * The touch layout: actions permanently visible, no tilt. A phone has no
 * hover, so a hover-only affordance is simply missing there.
 */
export const ProductCardsRevealed: Story = {
  render: () => (
    <MasonryGrid columns={2} className="max-w-130">
      {products.slice(0, 4).map((product) => (
        <ProductCard key={product.id} product={product} revealed tilt={false} />
      ))}
    </MasonryGrid>
  ),
};

export const SearchAndFilters: Story = {
  render: function SearchAndFiltersStory() {
    const [selected, setSelected] = useState<readonly string[]>(['near-me']);
    return (
      <div className="grid max-w-app gap-4">
        <div className="max-w-130">
          <SearchBar shortcut="⌘K" />
        </div>
        <FilterBar
          filters={filters}
          selected={selected}
          onOpenAdvanced={() => undefined}
          onToggle={(id, on) =>
            setSelected((current) =>
              on ? [...current, id] : current.filter((value) => value !== id),
            )
          }
        />
      </div>
    );
  },
};

export const BusinessResults: Story = {
  render: () => (
    <div className="grid max-w-160 gap-3">
      {venues.map((venue, index) => (
        <BusinessCard
          key={venue.id}
          business={venue}
          href={`/places/${venue.id}`}
          selected={index === 0}
          actions={
            <Button size="sm" variant="secondary">
              Choose venue
            </Button>
          }
        />
      ))}
    </div>
  ),
};

/**
 * The column ladder is an admin-overridable default (feature map §6, P23
 * `/admin/feed/rules`), so it arrives as a prop and lands on the element as a
 * custom property — never as a compiled-in breakpoint utility.
 */
export const AdminConfiguredColumns: Story = {
  render: () => (
    <div className="grid gap-6">
      <div className="grid gap-2">
        <code className="type-label text-foreground-subtle">
          default — column count derives from --masonry-col-min
        </code>
        <MasonryGrid className="max-w-app">
          {products.slice(0, 6).map((product) => (
            <ProductCard key={product.id} product={product} tilt={false} />
          ))}
        </MasonryGrid>
      </div>
      <div className="grid gap-2">
        <code className="type-label text-foreground-subtle">
          administrator configured a fixed ladder — {'{ sm: 1, md: 2, lg: 3, xl: 3 }'}
        </code>
        <MasonryGrid columns={{ sm: 1, md: 2, lg: 3, xl: 3 }} className="max-w-app">
          {products.slice(6, 12).map((product) => (
            <ProductCard key={product.id} product={product} tilt={false} />
          ))}
        </MasonryGrid>
      </div>
    </div>
  ),
};
