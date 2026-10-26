import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { AppHeader } from '../components/app-header.js';
import { Avatar } from '../components/avatar.js';
import { Button } from '../components/button.js';
import { CostShareTable, type CostShareRow } from '../components/cost-share-table.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/dialog.js';
import { FilterBar } from '../components/filter-bar.js';
import { Icon } from '../components/icon.js';
import { IconButton } from '../components/icon-button.js';
import { Input } from '../components/input.js';
import { MasonryGrid } from '../components/masonry-grid.js';
import {
  ProductCard,
  type FeedProduct,
  type ProductCardAction,
} from '../components/product-card.js';
import { RadioGroup } from '../components/radio-group.js';
import { SearchBar } from '../components/search-bar.js';
import { Switch } from '../components/switch.js';
import { Tabs, TabsList, TabsTrigger } from '../components/tabs.js';
import { Tag } from '../components/tag.js';
import { NotificationToast } from '../components/toast.js';
import { filters, nav, products, viewer } from '../fixtures/consumer-kit.js';
import type { CostShareScheme, Theme } from '../tokens.js';

/**
 * **The reference implementation.**
 *
 * `ui_kits/consumer-web/index.html` from the Claude Design project
 * `411fa410-99a3-4930-866b-3f80064b90e5`, rebuilt out of this package's own
 * components and fixtures. If the design and the code disagree, this story is
 * where it shows.
 *
 * Everything on screen is a `@jeiger/ui` export driven by
 * `src/fixtures/consumer-kit.ts`. Nothing is styled locally, and no app imports
 * the fixtures.
 *
 * Feature-map coverage: §5 search and filters · §6 the masonry feed, the Share
 * and Visit Site card icons and the meatball menu · §11 the event engine's
 * Meetup/Date split · §12 cost sharing and the invitation workflow.
 */
const meta = {
  title: 'Kits/Consumer web',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

type EventDraft = { product: FeedProduct; kind: 'meetup' | 'date' };
type ToastState = { title: string; message: string; tone: 'neutral' | 'ember' | 'success' };

/** What each card action says, mirroring the imported `ConsumerWebApp.jsx`. */
function messageFor(action: ProductCardAction, product: FeedProduct): ToastState | null {
  switch (action) {
    case 'like':
      return { title: 'Liked', message: `${product.name} · ${product.business}`, tone: 'ember' };
    case 'wishlist':
      return { title: 'Saved to Wishlist', message: product.name, tone: 'neutral' };
    case 'share':
      return { title: 'Link copied', message: 'Share it anywhere.', tone: 'neutral' };
    case 'visit':
      return { title: 'Opening site', message: product.business, tone: 'neutral' };
    case 'rate':
      return { title: 'Rate this product', message: '1–5 stars and a note.', tone: 'neutral' };
    case 'gift':
      return { title: 'Gift this', message: 'Send to a friend by email or phone.', tone: 'ember' };
    case 'open':
      return { title: product.name, message: product.business, tone: 'neutral' };
    default:
      return null;
  }
}

function ConsumerWeb() {
  const [theme, setTheme] = useState<Theme>('dark');
  const [dateMode, setDateMode] = useState(false);
  const [selectedFilters, setSelectedFilters] = useState<readonly string[]>(['near-me']);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [scheme, setScheme] = useState<CostShareScheme>('RPS_CHALLENGE');

  const isDate = draft?.kind === 'date';
  const visible = products
    .filter((product) => !selectedFilters.includes('featured') || product.featured)
    .filter((product) => !selectedFilters.includes('under-50') || product.priceMinor < 5000);

  const rows: readonly CostShareRow[] = isDate
    ? [
        { id: 'you', name: 'You', percent: 50 },
        { id: 'ravi', name: 'Ravi Menon', percent: 50 },
      ]
    : [
        { id: 'you', name: 'You', percent: 40 },
        { id: 'ravi', name: 'Ravi Menon', percent: 30 },
        { id: 'lena', name: 'Lena Kowalski', percent: 30 },
      ];

  // A Date Event's schemes and a Meetup's do not overlap (PDD §8.3), so a
  // choice made in one mode has to resolve to something legal in the other.
  const effectiveScheme: CostShareScheme = isDate
    ? scheme
    : scheme === 'RPS_CHALLENGE' || scheme === 'FIFTY_FIFTY'
      ? 'EQUAL'
      : scheme;

  const handleAction = (action: ProductCardAction, product: FeedProduct) => {
    if (action === 'create-meetup-event' || action === 'create-date-event') {
      setDraft({ product, kind: action === 'create-date-event' ? 'date' : 'meetup' });
      return;
    }
    setToast(messageFor(action, product));
  };

  return (
    <div
      data-theme={theme}
      className="min-h-screen bg-canvas bg-(image:--gradient-uv-glow) bg-no-repeat text-foreground"
    >
      <AppHeader
        nav={nav}
        theme={theme}
        onThemeChange={setTheme}
        search={<SearchBar shortcut="⌘K" />}
        actions={
          <>
            <Switch label="Date Mode" tone="uv" checked={dateMode} onCheckedChange={setDateMode} />
            <IconButton label="Notifications" variant="ghost">
              <Icon name="bell" />
            </IconButton>
            <IconButton label="Messages" variant="ghost">
              <Icon name="message-circle" />
            </IconButton>
          </>
        }
        account={<Avatar name={viewer.name} size="sm" verified />}
      />

      <main id="main" className="mx-auto max-w-app px-8 pt-7 pb-20">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-6">
          <div>
            <p className="type-label mb-2.5 text-uv">
              {dateMode ? 'Date mode · 3 matches nearby' : 'San Francisco · Saturday'}
            </p>
            <h1 className="type-h1 text-pretty">
              {dateMode ? 'Pick something. Propose a date.' : 'Find the thing. Make it an event.'}
            </h1>
          </div>
          <Button
            size="lg"
            iconLeft={<Icon name="calendar-plus" />}
            onClick={() => {
              const first = products[0];
              if (first) setDraft({ product: first, kind: dateMode ? 'date' : 'meetup' });
            }}
          >
            Create event
          </Button>
        </div>

        <FilterBar
          className="mb-6"
          filters={filters}
          selected={selectedFilters}
          onOpenAdvanced={() => undefined}
          onToggle={(id, on) =>
            setSelectedFilters((current) =>
              on ? [...current, id] : current.filter((value) => value !== id),
            )
          }
        />

        <MasonryGrid>
          {visible.map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              headingLevel={2}
              onAction={handleAction}
            />
          ))}
        </MasonryGrid>

        <p className="type-label grid place-items-center py-8 text-foreground-subtle">
          <span className="inline-flex items-center gap-2.5">
            <span aria-hidden="true" className="jg-spinner size-3.5" />
            loading more
          </span>
        </p>
      </main>

      {toast ? (
        <div className="fixed right-6 bottom-6 z-50">
          <NotificationToast {...toast} onDismiss={() => setToast(null)} />
        </div>
      ) : null}

      <Dialog open={draft !== null} onOpenChange={(open) => !open && setDraft(null)}>
        <DialogContent className="max-w-160">
          <DialogHeader>
            <DialogTitle>{isDate ? 'New Date Event' : 'New Meetup Event'}</DialogTitle>
            <DialogDescription>
              Theme is pre-filled from the product. Pick a venue and how the cost is shared.
            </DialogDescription>
          </DialogHeader>

          {draft ? (
            <div className="grid gap-4">
              <Tabs
                value={draft.kind}
                onValueChange={(next) => setDraft({ ...draft, kind: next as EventDraft['kind'] })}
              >
                <TabsList aria-label="Event type">
                  <TabsTrigger value="meetup">Meetup Event</TabsTrigger>
                  <TabsTrigger value="date">Date Event</TabsTrigger>
                </TabsList>
              </Tabs>

              <div className="grid gap-1.5">
                <span className="type-caption text-foreground-muted">Theme · products</span>
                <div className="flex flex-wrap gap-2">
                  <Tag selected removable icon={<Icon name="package" className="size-3.5" />}>
                    {draft.product.name}
                  </Tag>
                  <Tag icon={<Icon name="plus" className="size-3.5" />}>Add product</Tag>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Venue"
                  defaultValue={draft.product.business}
                  trailing={<Icon name="search" className="size-4" />}
                  hint="Venue-capable · capacity 24"
                />
                <Input
                  label="Date & time"
                  defaultValue="Fri 20 Sep · 20:00"
                  leading={<Icon name="calendar" className="size-4" />}
                />
              </div>

              <Input
                label={isDate ? 'Invitee' : 'Participants'}
                defaultValue={isDate ? 'Ravi Menon · +1 415 555 0134' : 'Ravi Menon, Lena Kowalski'}
                leading={<Icon name="users" className="size-4" />}
              />

              <div className="grid gap-1.5">
                <span className="type-caption text-foreground-muted">Cost sharing</span>
                <RadioGroup
                  layout={isDate ? 'stack' : 'row'}
                  value={effectiveScheme}
                  onValueChange={(next) => setScheme(next as CostShareScheme)}
                  options={
                    isDate
                      ? [
                          {
                            value: 'RPS_CHALLENGE',
                            label: 'RPS Challenge',
                            description: 'Winner free, loser pays',
                            icon: <Icon name="gamepad-2" className="size-4.5" />,
                          },
                          {
                            value: 'FIFTY_FIFTY',
                            label: '50 / 50',
                            icon: <Icon name="divide" className="size-4.5" />,
                          },
                          {
                            value: 'ORGANIZER_ALL',
                            label: 'I cover it',
                            icon: <Icon name="hand-coins" className="size-4.5" />,
                          },
                        ]
                      : [
                          {
                            value: 'ORGANIZER_ALL',
                            label: 'I cover it',
                            icon: <Icon name="hand-coins" className="size-4.5" />,
                          },
                          {
                            value: 'EQUAL',
                            label: 'Equal split',
                            icon: <Icon name="divide" className="size-4.5" />,
                          },
                          {
                            value: 'CUSTOM',
                            label: 'Custom %',
                            icon: <Icon name="percent" className="size-4.5" />,
                          },
                        ]
                  }
                />
              </div>

              <CostShareTable
                rows={rows}
                totalMinor={draft.product.priceMinor + 2400}
                currency={draft.product.currency}
                scheme={effectiveScheme}
              />
            </div>
          ) : null}

          <DialogFooter>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button
              iconRight={<Icon name="send" />}
              onClick={() => {
                setDraft(null);
                setToast({
                  title: 'Invitations sent',
                  message: isDate
                    ? 'Ravi will get an Accept / Reject form by email and SMS.'
                    : '3 participants got an Approve / Reject / Counter form.',
                  tone: 'success',
                });
              }}
            >
              Send invitations
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The full kit: masonry home, Date Mode, and Create Event ▸ Create Meetup Event / Set Up a Date from a card. */
export const MasonryHome: Story = {
  render: () => <ConsumerWeb />,
};
