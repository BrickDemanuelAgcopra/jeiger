/**
 * The Talk board — `/talk` (`SOC-4`, feature map §19 "Talk forum
 * (categories/cities, threads, replies, report)"; P88g, the phone twin of
 * P88e's web board).
 *
 * Public, like the API it reads: a signed-out reader browses and is offered a
 * sign-in where the composer would be. The city, category and order are the
 * screen's state and the route's parameters (`?city=&category=&sort=`), so a
 * universal link to a filtered web board opens the same board here; a
 * parameter that is not an id or a known order is ignored, the web's rule.
 *
 * What replaces the "Start a thread" button is `forumComposerState` over
 * `GET /forum/rules` **for the chosen city**, because the flag is per place:
 * with no city chosen the rules are asked with no country, which is why
 * "closed" then says to choose a city rather than that Talk is shut.
 */

import { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  FORUM_BOARD_PATH,
  FORUM_SORTS,
  forumCategoryOptionLabel,
  forumComposerState,
  forumThreadPath,
  type ForumRules,
  type ForumSort,
  type ForumThread,
} from '@jeiger/contracts';
import { Badge, Button, Card, Select, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import {
  FORUM_BOARD_PAGE_SIZE,
  forumBoard,
  forumCategoryGroups,
  forumCities,
  forumRules,
  type ForumCategoryGroup,
  type ForumCity,
} from '@/lib/api/forum';
import { describeError } from '@/lib/api/describe';
import { firstParam, idParam, newThreadRoute, signInRoute, sortParam } from '@/lib/forum-routes';
import {
  FORUM_KIND_LABELS,
  FORUM_SORT_LABELS,
  START_SENTENCES,
  WITHDRAWN_OUTCOME,
  repliesLabel,
  tombstoneTitle,
} from '@/lib/forum-copy';

const EVERY = '';

export default function TalkBoardScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{
    city?: string;
    category?: string;
    sort?: string;
    done?: string;
  }>();
  const [cityId, setCityId] = useState(idParam(params.city));
  const [categoryId, setCategoryId] = useState(idParam(params.category));
  const [sort, setSort] = useState(sortParam(params.sort));
  const withdrawn = firstParam(params.done) === 'withdrawn';

  const [cities, setCities] = useState<readonly ForumCity[]>([]);
  const [groups, setGroups] = useState<readonly ForumCategoryGroup[]>([]);
  const [threads, setThreads] = useState<readonly ForumThread[] | null>(null);
  const [total, setTotal] = useState(0);
  const [shownSort, setShownSort] = useState<ForumSort>('activity');
  const [rules, setRules] = useState<ForumRules | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [more, setMore] = useState(false);

  // The vocabularies are the same for everybody and read once.
  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      // Neither read throws: a failed one is an empty picker, which the screen says.
      const [found, kinds] = await Promise.all([forumCities(), forumCategoryGroups()]);
      if (!live) return;
      setCities(found.cities);
      setGroups(kinds);
    };
    void load();
    return () => {
      live = false;
    };
  }, []);

  const read = useCallback(async (): Promise<void> => {
    try {
      const [page, answered] = await Promise.all([
        forumBoard({ cityId, categoryId, sort, offset: 0 }),
        forumRules(cityId),
      ]);
      setThreads(page.items);
      setTotal(page.total);
      setShownSort(page.sort);
      setRules(answered);
      setFailure(null);
    } catch (caught) {
      setFailure(describeError(caught));
    }
  }, [categoryId, cityId, sort]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const loadMore = useCallback(async (): Promise<void> => {
    if (threads === null) return;
    setMore(true);
    try {
      const page = await forumBoard({ cityId, categoryId, sort, offset: threads.length });
      // A thread that moved up a page between reads is not listed twice.
      const seen = new Set(threads.map((thread) => thread.id));
      setThreads([...threads, ...page.items.filter((thread) => !seen.has(thread.id))]);
      setTotal(page.total);
    } catch (caught) {
      setFailure(describeError(caught));
    } finally {
      setMore(false);
    }
  }, [categoryId, cityId, sort, threads]);

  const composer = rules === null ? null : forumComposerState(rules);

  return (
    <Screen scroll insetBottom testID="talk-board">
      <ScreenHeader
        title="Talk"
        subtitle="Ask your city anything. Threads are filed under a city and a category."
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[3] }}>
        {withdrawn ? (
          <Text
            accessibilityLiveRegion="polite"
            testID="talk-withdrawn"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          >
            {WITHDRAWN_OUTCOME}
          </Text>
        ) : null}

        <Select
          label="City"
          options={[
            { value: EVERY, label: 'Every city' },
            ...cities.map((city) => ({ value: city.id, label: city.name })),
          ]}
          value={cityId ?? EVERY}
          onChange={(value) => setCityId(value === EVERY ? undefined : value)}
          testID="talk-filter-city"
        />
        <Select
          label="Category"
          options={[
            { value: EVERY, label: 'Every category' },
            ...groups.flatMap((group) =>
              group.options.map((option) => ({
                value: option.id,
                label:
                  option.depth === 0
                    ? `${FORUM_KIND_LABELS[group.kind]} › ${option.name}`
                    : forumCategoryOptionLabel(option),
              })),
            ),
          ]}
          value={categoryId ?? EVERY}
          onChange={(value) => setCategoryId(value === EVERY ? undefined : value)}
          testID="talk-filter-category"
        />
        <Select
          label="Order"
          options={FORUM_SORTS.map((value) => ({ value, label: FORUM_SORT_LABELS[value] }))}
          value={sort ?? shownSort}
          onChange={(value) => setSort(sortParam(value))}
          testID="talk-filter-sort"
        />

        {composer === 'post' ? (
          <Button
            onPress={() => router.push(newThreadRoute(cityId, categoryId) as never)}
            testID="talk-start"
          >
            Start a thread
          </Button>
        ) : composer === 'signIn' ? (
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              {START_SENTENCES.signIn}
            </Text>
            <Button
              variant="secondary"
              onPress={() => router.push(signInRoute(FORUM_BOARD_PATH) as never)}
              testID="talk-sign-in"
            >
              Sign in
            </Button>
          </View>
        ) : composer === 'closed' ? (
          <Text
            testID="talk-closed"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          >
            {cityId === undefined ? START_SENTENCES.closedNoCity : START_SENTENCES.closed}
          </Text>
        ) : null}

        {failure !== null && threads === null ? (
          <ErrorState message={failure} onRetry={() => void read()} />
        ) : threads === null ? (
          <Loading />
        ) : threads.length === 0 ? (
          <EmptyState icon="message-circle" title="No threads here yet." testID="talk-empty" />
        ) : (
          <>
            <Text
              testID="talk-count"
              style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}
            >
              {total === 1 ? '1 thread' : `${String(total)} threads`}
            </Text>
            {threads.map((thread) => (
              <ThreadRow key={thread.id} thread={thread} />
            ))}
            {failure === null ? null : (
              <Text
                accessibilityLiveRegion="polite"
                style={{ ...theme.type.caption, color: theme.colors.danger }}
              >
                {failure}
              </Text>
            )}
            {threads.length < total ? (
              <Button
                variant="secondary"
                loading={more}
                disabled={more}
                onPress={() => void loadMore()}
                testID="talk-more"
              >
                {`Older threads (${String(Math.min(FORUM_BOARD_PAGE_SIZE, total - threads.length))} more)`}
              </Button>
            ) : null}
          </>
        )}
      </View>
    </Screen>
  );
}

function ThreadRow({ thread }: { thread: ForumThread }) {
  const theme = useTheme();
  const title =
    thread.status === 'published' ? (thread.title ?? '') : tombstoneTitle(thread.status);
  const place = [thread.city?.name, thread.category?.name]
    .map((name) => name ?? 'No longer listed')
    .join(' · ');
  const author = thread.author?.displayName ?? 'Somebody without a display name';

  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${title}. ${repliesLabel(thread.replyCount)}.`}
      onPress={() => router.push(forumThreadPath(thread.id) as never)}
      testID={`talk-thread-${thread.id}`}
    >
      <Card variant="glass">
        <View style={{ gap: theme.space[1] }}>
          <View style={{ flexDirection: 'row', gap: theme.space[2], alignItems: 'center' }}>
            <Text
              style={{
                ...theme.type.title,
                flex: 1,
                color:
                  thread.status === 'published'
                    ? theme.colors.foreground
                    : theme.colors.foregroundSubtle,
              }}
            >
              {title}
            </Text>
            {thread.locked ? <Badge size="sm">Locked</Badge> : null}
          </View>
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
            {place}
          </Text>
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            {`${author} · ${repliesLabel(thread.replyCount)} · active ${new Date(thread.lastActivityAt).toLocaleString()}`}
          </Text>
        </View>
      </Card>
    </Pressable>
  );
}
