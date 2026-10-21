/**
 * A group — `/groups/:slug` (`GRP-1`..`GRP-4`, feature map §10).
 *
 * About, Events, Members and Discussions behind one segmented control rather
 * than four routes: on a phone these are four views of one thing a person is
 * deciding whether to join, and three extra screens to push and pop is three
 * extra places the join state can be stale.
 *
 * ## Two decisions, and neither is made here
 *
 * **Which join control to draw** is `joinStateOf` (contracts, shared with
 * `apps/web`), and it needs both halves of `GET /groups/:id/members/me`:
 * `relation` folds "asked and waiting", "left" and "never asked" into
 * `outsider`, which is right for deciding what to hide and wrong for drawing a
 * button. A pending person shown "Ask to join" sends a second request the API
 * only refuses.
 *
 * **Whether a section is withheld** is `hiddenForViewer`, the API's own answer
 * from `groupVisibilityFor`, and the screen says "the organizers keep this to
 * members" rather than drawing an empty list. An empty member list reads as
 * "nobody has joined", which for a private community is a lie rather than a
 * withholding — the same reason the API answers `memberCount: null` and not
 * zero.
 */

import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  formatEventWhen,
  isHidden,
  joinLabelKey,
  joinStateOf,
  mayTakePart,
  roleMessageKey,
  type Discussion,
  type Group,
  type GroupEventPage,
  type GroupMemberList,
  type GroupMembershipQuestion,
  type GroupTab,
  type GroupViewer,
  type JoinState,
} from '@jeiger/contracts';
import { Badge, Button, Card, GlassSurface, Input, Tabs, useTheme } from '@jeiger/ui-native';

import { AdSlot } from '@/components/ads/AdSlot';
import { DuesCard } from '@/components/giving/DuesCard';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import * as groups from '@/lib/api/groups';
import { useSession } from '@/lib/session/use-session';

const TABS: readonly { id: GroupTab; label: string }[] = [
  { id: 'about', label: 'About' },
  { id: 'events', label: 'Events' },
  { id: 'members', label: 'Members' },
  { id: 'discussions', label: 'Talk' },
];

export default function GroupScreen() {
  const theme = useTheme();
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const session = useSession();

  const [tab, setTab] = useState<GroupTab>('about');
  const [group, setGroup] = useState<Group | null>(null);
  const [viewer, setViewer] = useState<GroupViewer | null>(null);
  const [questions, setQuestions] = useState<readonly GroupMembershipQuestion[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    if (slug === undefined) return;
    try {
      const found = await groups.group(slug);
      setGroup(found);
      if (found !== null) {
        const [who, asked] = await Promise.all([
          session.status === 'signed-in' ? groups.groupViewer(found.id) : Promise.resolve(null),
          groups.groupQuestions(found.id),
        ]);
        setViewer(who);
        setQuestions(asked);
      }
      setFailure(null);
    } catch (caught) {
      setFailure(describeError(caught));
    } finally {
      setLoaded(true);
    }
  }, [session.status, slug]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (!loaded) {
    return (
      <Screen testID="group-screen">
        <ScreenHeader title="Group" />
        <Loading />
      </Screen>
    );
  }

  if (group === null) {
    return (
      <Screen testID="group-screen">
        <ScreenHeader title="Group" />
        <ErrorState
          message={failure ?? 'That group could not be found, or it is not listed publicly.'}
          onRetry={() => void read()}
        />
      </Screen>
    );
  }

  const state = joinStateOf(group, viewer, session.status === 'signed-in');

  return (
    <Screen scroll insetBottom testID="group-screen">
      <ScreenHeader
        title={group.name}
        subtitle={
          group.memberCount === null
            ? 'Members are kept to the group'
            : `${String(group.memberCount)} members`
        }
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <JoinPanel group={group} state={state} questions={questions} onChanged={read} />

        {/* TASK-103c · `RSVP-5` — dues. Read with a session only: it is the member's own. */}
        {session.status === 'signed-in' ? <DuesCard groupId={group.id} slug={group.slug} /> : null}

        <Tabs<GroupTab>
          label="Group sections"
          variant="segmented"
          items={TABS}
          value={tab}
          onChange={setTab}
          testID="group-tabs"
        />

        {tab === 'about' ? (
          <GlassSurface testID="group-about">
            <View style={{ gap: theme.space[2] }}>
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                {group.description ?? 'This group has not written a description yet.'}
              </Text>
              {group.topicIds.length === 0 ? null : (
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  {`${String(group.topicIds.length)} topics`}
                </Text>
              )}
            </View>
          </GlassSurface>
        ) : null}

        {tab === 'events' ? <EventsTab group={group} /> : null}
        {tab === 'members' ? (
          <MembersTab group={group} signedIn={session.status === 'signed-in'} />
        ) : null}
        {tab === 'discussions' ? <DiscussionsTab group={group} state={state} /> : null}

        {/* TASK-094h · `ADS-1`'s group-page placement (P94a's web slot); never this group. */}
        <AdSlot
          placement="group_page"
          pageSubjectId={group.id}
          categoryId={group.categoryId ?? undefined}
          locationId={group.locationId ?? undefined}
        />
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------- join */

function JoinPanel({
  group,
  state,
  questions,
  onChanged,
}: {
  group: Group;
  state: JoinState;
  questions: readonly GroupMembershipQuestion[];
  onChanged: () => Promise<void>;
}) {
  const theme = useTheme();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const act = useCallback(
    async (what: 'join' | 'leave'): Promise<void> => {
      setBusy(true);
      try {
        if (what === 'join') await groups.joinGroup(group.id, answers);
        else await groups.leaveGroup(group.id);
        await onChanged();
        setFailure(null);
      } catch (caught) {
        setFailure(describeError(caught));
      } finally {
        setBusy(false);
      }
    },
    [answers, group.id, onChanged],
  );

  if (state === 'organizer') {
    return (
      <GlassSurface testID="join-panel">
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          You run this group.
        </Text>
      </GlassSurface>
    );
  }

  if (state === 'banned' || state === 'closed') {
    return (
      <GlassSurface testID="join-panel">
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          {state === 'banned'
            ? 'You cannot join this group.'
            : 'This group is not open to new members.'}
        </Text>
      </GlassSurface>
    );
  }

  if (state === 'sign_in') {
    return (
      <Button fullWidth onPress={() => router.push('/(auth)/login')} testID="join-sign-in">
        Sign in to join
      </Button>
    );
  }

  if (state === 'pending') {
    return (
      <GlassSurface testID="join-panel">
        <View style={{ gap: theme.space[2] }}>
          <Badge tone="warning" size="sm">
            Waiting
          </Badge>
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            An organizer has your request. You will hear when they answer.
          </Text>
          <Button
            variant="ghost"
            size="sm"
            onPress={() => void act('leave')}
            loading={busy}
            disabled={busy}
            testID="withdraw-request"
          >
            Withdraw
          </Button>
        </View>
      </GlassSurface>
    );
  }

  if (state === 'member') {
    return (
      <Button
        variant="secondary"
        fullWidth
        onPress={() => void act('leave')}
        loading={busy}
        disabled={busy}
        testID="leave-group"
      >
        Leave this group
      </Button>
    );
  }

  return (
    <GlassSurface testID="join-panel">
      <View style={{ gap: theme.space[3] }}>
        {questions.map((question) => (
          <Input
            key={question.id}
            label={question.prompt}
            value={answers[question.id] ?? ''}
            onChangeText={(value) =>
              setAnswers((current) => ({ ...current, [question.id]: value }))
            }
            multiline
            hint={question.required ? 'Required' : undefined}
            testID={`join-answer-${question.id}`}
          />
        ))}
        {failure === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.caption, color: theme.colors.danger }}
          >
            {failure}
          </Text>
        )}
        <Button
          fullWidth
          onPress={() => void act('join')}
          loading={busy}
          disabled={busy}
          testID="join-group"
        >
          {/* The group's policy decides the wording, not the viewer's choice. */}
          {joinLabelKey(group.membershipPolicy) === 'join' ? 'Join' : 'Ask to join'}
        </Button>
      </View>
    </GlassSurface>
  );
}

/* ------------------------------------------------------------------- tabs */

function Hidden({ what }: { what: string }) {
  const theme = useTheme();
  return (
    <GlassSurface testID="group-hidden">
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
        {`The organizers keep ${what} to members of this group.`}
      </Text>
    </GlassSurface>
  );
}

function EventsTab({ group }: { group: Group }) {
  const theme = useTheme();
  const [page, setPage] = useState<GroupEventPage | null>(null);
  const [loaded, setLoaded] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void (async () => {
        setPage(await groups.groupEvents(group.id, 'upcoming').catch(() => null));
        setLoaded(true);
      })();
    }, [group.id]),
  );

  if (!loaded) return <Loading />;
  /*
   * `GroupHiddenSection` has no `events` member, because the events list is not
   * a section the group hides — it is a read the event module refuses outright
   * (404) to somebody who may not see a private group's calendar. So `null` is
   * the withholding here, and an empty list genuinely means nothing is coming
   * up. Collapsing the two would tell a stranger a private group has no events.
   */
  if (page === null) return <Hidden what="its events" />;
  if (page.items.length === 0) {
    return <EmptyState icon="calendar" title="No events coming up" />;
  }

  return (
    <View style={{ gap: theme.space[2] }} testID="group-events">
      {page.items.map((event) => (
        <Pressable
          key={event.id}
          accessibilityRole="button"
          onPress={() => router.push(`/events/${encodeURIComponent(event.id)}`)}
          testID={`group-event-${event.id}`}
        >
          <Card variant="glass">
            <View style={{ gap: theme.space[1] }}>
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                {event.title ?? 'Untitled event'}
              </Text>
              <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                {formatEventWhen(event, 'en-GB') ?? 'No time set yet'}
              </Text>
            </View>
          </Card>
        </Pressable>
      ))}
    </View>
  );
}

function MembersTab({ group, signedIn }: { group: Group; signedIn: boolean }) {
  const theme = useTheme();
  const [list, setList] = useState<GroupMemberList | null>(null);
  const [loaded, setLoaded] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void (async () => {
        if (!signedIn) {
          setLoaded(true);
          return;
        }
        setList(await groups.groupMembers(group.id).catch(() => null));
        setLoaded(true);
      })();
    }, [group.id, signedIn]),
  );

  if (isHidden(group, 'member_list')) return <Hidden what="its member list" />;
  if (!signedIn) {
    return (
      <EmptyState
        icon="users"
        title="Sign in to see who is here"
        message="The member directory is shown to people with accounts."
        action={
          <Button size="sm" onPress={() => router.push('/(auth)/login')}>
            Sign in
          </Button>
        }
      />
    );
  }
  if (!loaded) return <Loading />;
  if (list === null || list.items.length === 0) {
    return <EmptyState icon="users" title="Nobody listed" />;
  }

  return (
    <View style={{ gap: theme.space[2] }} testID="group-members">
      {list.items.map((member) => {
        const role = member.roles.map(roleMessageKey).find((key) => key !== null) ?? null;
        return (
          <Card variant="glass" key={member.id}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground, flex: 1 }}>
                {member.displayName ?? 'A member'}
              </Text>
              {role === null ? null : (
                <Badge tone="neutral" size="sm">
                  {role.replaceAll('_', ' ')}
                </Badge>
              )}
            </View>
          </Card>
        );
      })}
    </View>
  );
}

function DiscussionsTab({ group, state }: { group: Group; state: JoinState }) {
  const theme = useTheme();
  const [board, setBoard] = useState<readonly Discussion[] | null>(null);
  const [loaded, setLoaded] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void (async () => {
        const page = await groups.discussionBoard(group.id).catch(() => null);
        setBoard(page?.items ?? null);
        setLoaded(true);
      })();
    }, [group.id]),
  );

  if (isHidden(group, 'discussions')) return <Hidden what="its discussions" />;
  if (!loaded) return <Loading />;

  return (
    <View style={{ gap: theme.space[2] }} testID="group-discussions">
      {mayTakePart(state) ? (
        <Button
          variant="secondary"
          size="sm"
          onPress={() => router.push(`/groups/${encodeURIComponent(group.slug)}/discussions/new`)}
          testID="start-discussion"
        >
          Start a discussion
        </Button>
      ) : (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          Members of this group can post and reply.
        </Text>
      )}

      {board === null || board.length === 0 ? (
        <EmptyState icon="message-circle" title="Nothing said yet" />
      ) : (
        board.map((discussion) => (
          <Pressable
            key={discussion.id}
            accessibilityRole="button"
            onPress={() =>
              router.push(
                `/groups/${encodeURIComponent(group.slug)}/discussions/${encodeURIComponent(discussion.id)}`,
              )
            }
            testID={`discussion-row-${discussion.id}`}
          >
            <Card variant="glass">
              <View style={{ gap: theme.space[1] }}>
                <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                  {discussion.title}
                </Text>
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  {`${String(discussion.replyCount)} replies`}
                </Text>
              </View>
            </Card>
          </Pressable>
        ))
      )}
    </View>
  );
}
