/**
 * Browse groups — `/groups` (`GRP-1`, feature map §10 Consumer "Join, browse").
 *
 * ## The directory is search, and that is the whole implementation
 *
 * There is no `GET /groups`, and there should not be. `group_index` already
 * knows which groups belong in a directory — a private or unapproved group is
 * absent from it — so the one filter a directory needs is the one the index
 * applies, and `GET /search?types=group` is that. A second listing endpoint
 * would be a second answer to "which groups exist", and they would drift.
 *
 * `apps/web`'s `/groups` page reached the same conclusion first; this screen is
 * the phone's half of it.
 */

import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Card, Icon, Input, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { search } from '@/lib/api/discovery';
import { useSession } from '@/lib/session/use-session';

interface GroupHit {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string | null;
}

export default function GroupsScreen() {
  const theme = useTheme();
  const session = useSession();
  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<readonly GroupHit[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useCallback(async (): Promise<void> => {
    setBusy(true);
    try {
      const results = await search({ q: term.trim(), types: ['group'], limit: 25 });
      setHits(
        results.items.map((item) => ({
          id: item.id,
          slug: item.slug,
          name: item.name,
          description: item.description,
        })),
      );
      setFailure(null);
    } catch (caught) {
      setFailure(describeError(caught));
    } finally {
      setBusy(false);
    }
  }, [term]);

  return (
    <Screen scroll insetBottom testID="groups-screen">
      <ScreenHeader title="Groups" subtitle="Find a community to join" />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        {/* TASK-103c · `RSVP-5` — the groups this account pays dues to. */}
        {session.status === 'signed-in' ? (
          <Button
            variant="secondary"
            size="sm"
            onPress={() => router.push('/dues')}
            testID="groups-my-dues"
          >
            My dues
          </Button>
        ) : null}
        <Input
          label="Search"
          placeholder="Running, board games, Spanish…"
          value={term}
          onChangeText={setTerm}
          returnKeyType="search"
          onSubmitEditing={() => void run()}
          autoCorrect={false}
          leading={<Icon name="search" size={16} color={theme.colors.foregroundSubtle} />}
          testID="groups-search"
        />

        {busy ? (
          <Loading />
        ) : failure !== null ? (
          <ErrorState message={failure} onRetry={() => void run()} />
        ) : hits === null ? (
          <EmptyState
            icon="users"
            title="Search for a group"
            message="Groups you can join are the ones listed publicly. Private communities are found through an invitation."
          />
        ) : hits.length === 0 ? (
          <EmptyState icon="users" title="Nothing matched" message="Try a different word." />
        ) : (
          hits.map((hit) => (
            <Pressable
              key={hit.id}
              accessibilityRole="button"
              // `GET /groups/:idOrSlug` takes either, and the slug is the
              // readable one, so that is what the route carries.
              onPress={() => router.push(`/groups/${encodeURIComponent(hit.slug)}`)}
              testID={`group-row-${hit.id}`}
            >
              <Card variant="glass">
                <View style={{ gap: theme.space[1] }}>
                  <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                    {hit.name}
                  </Text>
                  {hit.description === null ? null : (
                    <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                      {hit.description}
                    </Text>
                  )}
                </View>
              </Card>
            </Pressable>
          ))
        )}
      </View>
    </Screen>
  );
}
