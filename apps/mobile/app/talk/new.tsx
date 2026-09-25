/**
 * Start a Talk thread — `/talk/new` (`SOC-4`; P88g, the phone twin of P88e's
 * `/talk/new`).
 *
 * **The city comes first**, because the rules are per place: `talk_forum` is
 * asked for the city's country and `forum.limits` may be region-scoped, so the
 * composer is bounded by `GET /forum/rules?cityId=` for the chosen city and is
 * not drawn until that answer is in. Choosing another city re-reads them.
 *
 * The fields live in state, and a refusal (a spent daily allowance, a board
 * that closed a moment ago, a length the operator lowered) keeps every one of
 * them — the web had to learn this the hard way (P88e); the phone simply never
 * clears on failure. A success **replaces** this screen with the thread, so
 * Back goes to the board rather than to a composer that already posted.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import {
  forumCategoryOptionLabel,
  forumComposerState,
  forumThreadPath,
  type ForumRules,
} from '@jeiger/contracts';
import { Button, Input, Select, useTheme } from '@jeiger/ui-native';

import { Loading, Screen, ScreenHeader } from '@/components/Screen';
import {
  forumCategoryGroups,
  forumCities,
  forumRules,
  startThread,
  type ForumCategoryGroup,
  type ForumCity,
} from '@/lib/api/forum';
import {
  FORUM_KIND_LABELS,
  START_SENTENCES,
  forumProblemOf,
  type ForumProblem,
} from '@/lib/forum-copy';
import { idParam, newThreadRoute, signInRoute } from '@/lib/forum-routes';

export default function NewTalkThreadScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ city?: string; category?: string }>();
  const [cityId, setCityId] = useState(idParam(params.city));
  const [categoryId, setCategoryId] = useState(idParam(params.category) ?? '');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  const [cities, setCities] = useState<readonly ForumCity[] | null>(null);
  const [groups, setGroups] = useState<readonly ForumCategoryGroup[]>([]);
  /*
   * The rules, tagged with the city they answer for: a stale answer for the
   * previous city is never drawn, and nothing has to be reset when the city
   * changes (`undefined` = not yet answered for this city).
   */
  const [answered, setAnswered] = useState<{
    readonly cityId: string;
    readonly rules: ForumRules | null;
  } | null>(null);
  const rules = cityId !== undefined && answered?.cityId === cityId ? answered.rules : undefined;
  const [problem, setProblem] = useState<ForumProblem | null>(null);
  const [busy, setBusy] = useState(false);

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

  // The rules for the chosen city, re-read whenever it changes.
  useEffect(() => {
    if (cityId === undefined) return undefined;
    let live = true;
    const load = async (): Promise<void> => {
      let found: ForumRules | null;
      try {
        found = await forumRules(cityId);
      } catch {
        found = null;
      }
      if (live) setAnswered({ cityId, rules: found });
    };
    void load();
    return () => {
      live = false;
    };
  }, [cityId]);

  const post = useCallback(async (): Promise<void> => {
    if (cityId === undefined) return;
    setBusy(true);
    setProblem(null);
    try {
      const created = await startThread({
        cityId,
        categoryId,
        title: title.trim(),
        body: body.trim(),
      });
      router.replace(forumThreadPath(created.id) as never);
    } catch (caught) {
      setProblem(forumProblemOf(caught, 'That thread could not be started.', new Date()));
    } finally {
      setBusy(false);
    }
  }, [body, categoryId, cityId, title]);

  const categoryOptions = groups.flatMap((group) =>
    group.options.map((option) => ({
      value: option.id,
      label:
        option.depth === 0
          ? `${FORUM_KIND_LABELS[group.kind]} › ${option.name}`
          : forumCategoryOptionLabel(option),
    })),
  );
  const state = rules === null || rules === undefined ? null : forumComposerState(rules);

  return (
    <Screen scroll insetBottom testID="talk-new">
      <ScreenHeader title="Start a thread" />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        {cities === null ? (
          <Loading />
        ) : cities.length === 0 ? (
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            There are no cities to post in yet.
          </Text>
        ) : (
          <Select
            label="Which city is this about?"
            placeholder="Choose a city"
            options={cities.map((city) => ({ value: city.id, label: city.name }))}
            value={cityId}
            onChange={(value) => setCityId(value)}
            testID="talk-new-city"
          />
        )}
        {problem?.fields['cityId'] === undefined ? null : (
          <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>
            {problem.fields['cityId']}
          </Text>
        )}

        {cityId === undefined ? null : rules === undefined ? (
          <Loading />
        ) : rules === null ? (
          <Text style={{ ...theme.type.bodySm, color: theme.colors.danger }}>
            That city could not be found. Choose another.
          </Text>
        ) : state === 'closed' ? (
          <Text
            testID="talk-new-closed"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          >
            {START_SENTENCES.closed}
          </Text>
        ) : state === 'signIn' ? (
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              {START_SENTENCES.signIn}
            </Text>
            <Button
              variant="secondary"
              onPress={() =>
                router.push(signInRoute(newThreadRoute(cityId, categoryId || undefined)) as never)
              }
              testID="talk-new-sign-in"
            >
              Sign in
            </Button>
          </View>
        ) : categoryOptions.length === 0 ? (
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            There are no categories to file a thread under yet.
          </Text>
        ) : (
          <>
            <Select
              label="Category"
              placeholder="Choose a category"
              options={categoryOptions}
              value={categoryId}
              onChange={setCategoryId}
              testID="talk-new-category"
            />
            {problem?.fields['categoryId'] === undefined ? null : (
              <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>
                {problem.fields['categoryId']}
              </Text>
            )}
            <Input
              label="Title"
              value={title}
              onChangeText={setTitle}
              maxLength={rules.titleMax}
              error={problem?.fields['title']}
              testID="talk-new-title"
            />
            <Input
              label="What would you like to ask or say?"
              value={body}
              onChangeText={setBody}
              multiline
              numberOfLines={6}
              maxLength={rules.bodyMax}
              error={problem?.fields['body']}
              testID="talk-new-body"
            />
            {problem === null ? null : (
              <Text
                accessibilityLiveRegion="polite"
                testID="talk-new-problem"
                style={{ ...theme.type.bodySm, color: theme.colors.danger }}
              >
                {problem.message}
              </Text>
            )}
            <Button
              fullWidth
              onPress={() => void post()}
              loading={busy}
              disabled={
                busy || categoryId === '' || title.trim().length === 0 || body.trim().length === 0
              }
              testID="talk-new-post"
            >
              Post thread
            </Button>
          </>
        )}
      </View>
    </Screen>
  );
}
