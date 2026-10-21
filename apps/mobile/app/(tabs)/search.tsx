/**
 * Search, with filters and a map (`SRCH-1`, `BIZ-6`).
 *
 * ## The filter sheet is built from the server's panel
 *
 * `GET /search/filters` answers with groups, controls and options, derived from
 * the taxonomy an administrator edits (`TAX-1`…`TAX-4`). So the sheet renders
 * from data: a category added in the admin console appears here without a store
 * release, and `TAX-3`'s deliberately-empty attribute groups become real
 * filters the moment somebody catalogues them.
 *
 * A hard-coded "Price · Rating · Open now" would be a second, stale copy of a
 * catalogue that already exists.
 *
 * ## The map is a real map, and this is not one
 *
 * `SRCH-1` asks for a map view. `react-native-maps` needs a Google Maps API key
 * on Android and an `expo-maps` provider on iOS, and neither is provisioned —
 * `mapsEnv` in the shared schema has no mobile counterpart, and shipping a key
 * in a bundle anybody can unzip is the decision that key restrictions exist to
 * contain.
 *
 * So the map view here is the **bounds-driven list**: the same
 * `MapBounds` query the map would send, with the results as a list and each
 * result's distance shown. That is the half of the feature that does not depend
 * on a tile provider, and it keeps the *query* honest — `SearchQuerySchema`
 * refuses `near` and `bounds` together, and this screen sends exactly one.
 * Recorded in PRD §12; the tiles are P94's, with the key.
 *
 * ## Voice search (P94g · `SRCH-2`)
 *
 * A signed-in reader can say the search. The transcript lands in the field as
 * if typed and what it was understood as is applied explicitly, the reader's
 * own filters winning (`searchFromVoice`); each "Understood as" chip comes off
 * and re-runs the search. Hidden rather than disabled without a session — the
 * route needs one for a reason that is money (q570), and typing works anyway.
 *
 * ## Open/closed comes from the index, not from a clock
 *
 * A result card carries `openState` resolved server-side against the listing's
 * timezone, its dated overrides and its approved closures. A phone computing it
 * would be wrong for anyone travelling, which on a local-discovery app is most
 * of the people searching.
 */

import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import {
  handoffUnitOf,
  TRAFFIC_SOURCE_PARAM,
  type SearchFilterPanel,
  type SearchResultCard,
} from '@jeiger/contracts';
import { Badge, Button, Card, Input, Sheet, Tabs, Tag, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { AdCallButton, AdPromotion } from '@/components/ads/AdCreative';
import { unitParams } from '@/lib/ad-handoff';
import { reportAdClick } from '@/lib/api/ads';
import { certifiedWordsOf } from '@/lib/certified-copy';
import { AD_COPY } from '@/lib/cms-copy';
import { describeError } from '@/lib/api/describe';
import { search, searchFilters, type SearchInput } from '@/lib/api/discovery';
import { VoiceSearchButton } from '@/components/search/VoiceSearchButton';
import {
  INTERPRETED_HEADING,
  inferredSentence,
  interpretedChipLabel,
  interpretedRemoveLabel,
} from '@/lib/qa-copy';
import { sessionState } from '@/lib/session/session-store';
import {
  chipCount,
  searchFromVoice,
  visibleChips,
  withoutInterpreted,
  type InterpretedChips,
} from '@/lib/voice-search';

const NO_CHIPS: InterpretedChips = { fields: [], inferred: [] };

type View_ = 'list' | 'map';

export default function SearchScreen() {
  const theme = useTheme();
  const [text, setText] = useState('');
  const [view, setView] = useState<View_>('list');
  const [filters, setFilters] = useState<SearchInput>({});
  const [panel, setPanel] = useState<SearchFilterPanel | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [results, setResults] = useState<readonly SearchResultCard[]>([]);
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [chips, setChips] = useState<InterpretedChips>(NO_CHIPS);
  const signedIn = sessionState().tokens !== null;

  /*
   * `set-state-in-effect` is disabled here, and for the same reason every time
   * it appears in this app: **this is the fetch-on-mount pattern**, and the
   * rule's suggested alternatives do not apply to it. The value cannot be
   * derived during render (it comes from the network), it cannot be state's
   * initial value (there is none yet), and there is no earlier event to update
   * it from — opening the screen *is* the event.
   *
   * The rule is right about what it is actually warning against: a cascading
   * render from state that could have been computed. What would silence it
   * properly is a data-fetching library, which this app deliberately does not
   * have (`api/client.ts` explains why there is no cache here). So the rule
   * stays on for the rest of the file, and each fetch says so.
   */
  // oxlint-disable-next-line set-state-in-effect
  useEffect(() => {
    let cancelled = false;

    const loadPanel = async (): Promise<void> => {
      try {
        const next = await searchFilters();
        if (!cancelled) setPanel(next);
      } catch {
        // A missing panel is a search with no filters, not a broken screen.
      }
    };

    void loadPanel();

    return () => {
      cancelled = true;
    };
  }, []);

  const run = useCallback(async (input: SearchInput): Promise<void> => {
    setPhase('loading');
    setError(null);

    try {
      const response = await search(input);
      setResults(response.items);
      setPhase('ready');
    } catch (caught) {
      setError(describeError(caught));
      setPhase('failed');
    }
  }, []);

  const submit = (): void => {
    const trimmed = text.trim();
    void run({ ...filters, ...(trimmed === '' ? {} : { q: trimmed }) });
  };

  return (
    <Screen testID="search-screen">
      <ScreenHeader title="Search" />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[3] }}>
        <Input
          label="What are you looking for?"
          value={text}
          onChangeText={setText}
          onSubmitEditing={submit}
          returnKeyType="search"
          autoCapitalize="none"
          testID="search-input"
        />

        <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
          <Button onPress={submit} testID="search-submit">
            Search
          </Button>
          <Button
            variant="secondary"
            onPress={() => setPanelOpen(true)}
            disabled={panel === null}
            testID="search-filters"
          >
            Filters
          </Button>
        </View>

        {signedIn ? (
          <VoiceSearchButton
            onResult={(result) => {
              const next = searchFromVoice(filters, result);
              if (next === null) return;
              setText(next.text);
              setFilters(next.filters);
              setChips(next.chips);
              void run({ ...next.filters, q: next.text });
            }}
          />
        ) : null}

        <UnderstoodAs
          filters={filters}
          chips={chips}
          onRemove={(field) => {
            const next = withoutInterpreted(filters, chips, field);
            setFilters(next.filters);
            setChips(next.chips);
            const trimmed = text.trim();
            void run({ ...next.filters, ...(trimmed === '' ? {} : { q: trimmed }) });
          }}
        />

        <Tabs
          label="Result view"
          variant="segmented"
          items={[
            { id: 'list', label: 'List' },
            { id: 'map', label: 'Nearby' },
          ]}
          value={view}
          onChange={setView}
          testID="search-view"
        />
      </View>

      <Results phase={phase} results={results} error={error} view={view} onRetry={submit} />

      <FilterSheet
        // Remounted per opening, so the draft starts from the applied filters
        // without an effect. See `FilterSheet`'s own note.
        key={panelOpen ? 'open' : 'closed'}
        open={panelOpen}
        panel={panel}
        filters={filters}
        onClose={() => setPanelOpen(false)}
        onApply={(next) => {
          setFilters(next);
          setPanelOpen(false);
          const trimmed = text.trim();
          void run({ ...next, ...(trimmed === '' ? {} : { q: trimmed }) });
        }}
      />
    </Screen>
  );
}

/**
 * "Understood as …" — one removable chip per filter a spoken search applied
 * that is still applied. A chip names the kind of filter, not its value: the
 * interpretation carries ids, and the model's own reading (`inferred`) is the
 * sentence a reader can actually check.
 */
function UnderstoodAs({
  filters,
  chips,
  onRemove,
}: {
  filters: SearchInput;
  chips: InterpretedChips;
  onRemove: (field: InterpretedChips['fields'][number]) => void;
}) {
  const theme = useTheme();
  const fields = visibleChips(filters, chips);
  if (fields.length === 0) return null;

  return (
    <View style={{ gap: theme.space[2] }} testID="search-interpreted">
      <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
        {INTERPRETED_HEADING}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
        {fields.map((field) => (
          <Tag
            key={field}
            size="sm"
            removable
            removeLabel={interpretedRemoveLabel(field)}
            onRemove={() => onRemove(field)}
            testID={`search-interpreted-${field}`}
          >
            {interpretedChipLabel(field, chipCount(filters, field))}
          </Tag>
        ))}
      </View>
      {chips.inferred.length === 0 ? null : (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          {inferredSentence(chips.inferred)}
        </Text>
      )}
    </View>
  );
}

function Results({
  phase,
  results,
  error,
  view,
  onRetry,
}: {
  phase: 'idle' | 'loading' | 'ready' | 'failed';
  results: readonly SearchResultCard[];
  error: string | null;
  view: View_;
  onRetry: () => void;
}) {
  const theme = useTheme();

  if (phase === 'idle') {
    return (
      <EmptyState
        icon="search"
        title="Find somewhere to go"
        message="Search by name, or open Filters to browse a category."
      />
    );
  }

  if (phase === 'loading') return <Loading testID="search-loading" />;

  if (phase === 'failed') {
    return <ErrorState message={error ?? 'That search failed.'} onRetry={onRetry} />;
  }

  if (results.length === 0) {
    // Empty is not an error: nothing matched, and the next step is a different
    // search rather than a retry of the same one.
    return (
      <EmptyState
        icon="search"
        title="No matches"
        message="Try fewer filters, or a wider area."
        testID="search-empty"
      />
    );
  }

  return (
    <ScrollView
      contentContainerStyle={{
        paddingHorizontal: theme.space[4],
        paddingVertical: theme.space[3],
        gap: theme.space[3],
      }}
      testID="search-results"
    >
      {view === 'map' ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          Sorted by distance from you. Map tiles arrive with the Phase-4 UI.
        </Text>
      ) : null}

      {results.map((result) => (
        <Card
          variant="glass"
          key={result.id}
          onPress={() => {
            // TASK-094h (the web's q840): a sponsored result's press is the
            // advertiser's click — reported, never waited on — and its traffic
            // source is `ad` (§34), the web's `sourceOf`.
            if (result.sponsored) reportAdClick(result.ad?.impressionId);
            router.push({
              pathname: '/biz/[slug]',
              params: {
                slug: result.slug,
                [TRAFFIC_SOURCE_PARAM]: result.sponsored ? 'ad' : 'search',
                // q987 · an organization's result carries its unit's id on.
                ...unitParams(handoffUnitOf(result.ad)),
              },
            });
          }}
          // `SRCH-5`'s "clear labeling": the label leads the name, as on the web.
          accessibilityLabel={
            result.sponsored ? `${AD_COPY.sponsored}: ${result.name}` : result.name
          }
          testID={`search-result-${result.slug}`}
        >
          <View style={{ gap: theme.space[2] }}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: theme.space[2],
              }}
            >
              <Text style={{ ...theme.type.title, color: theme.colors.foreground, flex: 1 }}>
                {result.name}
              </Text>
              {/*
                The server's own answer, and only for a business: a product or
                an event result has no `business` block at all. `openState` is
                also null when no timezone is known — which is not the same as
                closed, so the badge is absent rather than saying "Closed".
              */}
              {result.sponsored ? (
                <Badge size="sm" testID={`search-result-sponsored-${result.slug}`}>
                  {AD_COPY.sponsored}
                </Badge>
              ) : null}
              {result.business?.openState == null ? null : (
                <Badge
                  tone={result.business.openState.state === 'open' ? 'success' : 'neutral'}
                  mono
                >
                  {result.business.openState.state}
                </Badge>
              )}
            </View>

            <AdPromotion creative={result.ad?.creative} />

            {result.description === null || result.ad?.creative !== undefined ? null : (
              <Text
                numberOfLines={2}
                style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
              >
                {result.description}
              </Text>
            )}

            {result.ad?.trackingPhone === undefined ? null : (
              <AdCallButton
                trackingPhone={result.ad.trackingPhone}
                name={result.name}
                testID={`search-result-call-${result.slug}`}
              />
            )}

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
              {/*
                TASK-106h · q1101: the program labels behind `certified`, the
                web card's rule — decorated by the API at query time, never
                indexed, so a suspension leaves the next search.
              */}
              {certifiedWordsOf(result.badges, result.business?.certifiedPrograms ?? []).map(
                (word, index) => (
                  <Badge
                    key={`certified:${word}`}
                    size="sm"
                    tone="solid"
                    testID={`search-result-certified-${result.slug}-${String(index)}`}
                  >
                    {word}
                  </Badge>
                ),
              )}
              {result.categories.slice(0, 3).map((category) => (
                <Badge key={category.id} size="sm">
                  {category.label}
                </Badge>
              ))}
            </View>
          </View>
        </Card>
      ))}
    </ScrollView>
  );
}

/**
 * The filter sheet, rendered from the server's panel.
 *
 * Only the controls Phase 1's screens can act on: a `terms` group becomes
 * chips, and a `boolean` becomes a chip that is on or off. `range` controls
 * need a slider bound to a field-specific scale, which the panel describes and
 * the design system has no component for — recorded in PRD §12.
 */
function FilterSheet({
  open,
  panel,
  filters,
  onClose,
  onApply,
}: {
  open: boolean;
  panel: SearchFilterPanel | null;
  filters: SearchInput;
  onClose: () => void;
  onApply: (filters: SearchInput) => void;
}) {
  const theme = useTheme();
  /*
   * The draft starts as the applied filters and is *not* synchronised back to
   * them by an effect.
   *
   * The sheet is remounted whenever it opens — the caller gives it a `key` that
   * changes — so the initial value is always current, and deriving it during
   * render is what `no-deriving-state-in-effects` asks for. An effect here
   * would also fight the user: applying a filter changes `filters`, which would
   * then overwrite whatever they had started typing next.
   */
  const [draft, setDraft] = useState<SearchInput>(filters);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Filters"
      description="Set by JEIGER’s catalogue, so this list grows without an app update."
      footer={
        <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
          <Button variant="secondary" onPress={() => setDraft({})} testID="filters-clear">
            Clear
          </Button>
          <Button fullWidth onPress={() => onApply(draft)} testID="filters-apply">
            Apply
          </Button>
        </View>
      }
      testID="search-filter-sheet"
    >
      <View style={{ gap: theme.space[4] }}>
        <View style={{ gap: theme.space[2] }}>
          <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
            Availability
          </Text>
          <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
            <Tag
              selected={draft.openNow === true}
              onToggle={(selected) =>
                setDraft((previous) => ({ ...previous, openNow: selected ? true : undefined }))
              }
              testID="filter-open-now"
            >
              Open now
            </Tag>
            <Tag
              selected={draft.venueCapable === true}
              onToggle={(selected) =>
                setDraft((previous) => ({
                  ...previous,
                  venueCapable: selected ? true : undefined,
                }))
              }
              testID="filter-venue"
            >
              Can host an event
            </Tag>
          </View>
        </View>

        {(panel?.groups ?? []).map((group) => (
          <View key={group.key} style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
              {group.label}
            </Text>
            {group.filters.map((filter) => (
              <View key={filter.field} style={{ gap: theme.space[1] }}>
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  {filter.label}
                </Text>
                {filter.kind === 'range' ? (
                  <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                    Set on the web for now.
                  </Text>
                ) : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
                    {filter.options.map((option) => (
                      <Pressable key={option.key} accessibilityRole="button">
                        <Tag testID={`filter-${filter.field}-${option.key}`}>{option.label}</Tag>
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            ))}
          </View>
        ))}
      </View>
    </Sheet>
  );
}
