/**
 * Profiles ▸ Interests/Topics (`TAX-2`, feature map §3, §35, §40).
 *
 * One taxonomy behind two surfaces: the interests somebody picks on a profile
 * and the topics a group or an event is tagged with. They are the same table
 * because they are the same vocabulary — a person interested in live music and
 * an event about live music have to be findable by the same word — and a
 * console that split them would let the two drift.
 *
 * Merged topics are listed. A merge has no undo button, so an accidental one
 * has to be *findable*, and a hidden row is not.
 */

import type { Metadata } from 'next';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { CreateTopicForm } from '@/components/profiles/create-topic-form';
import { TopicRow } from '@/components/profiles/topic-row';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { listTopics } from '@/lib/server/taxonomy';

export const metadata: Metadata = { title: 'Interests/Topics' };

export default async function InterestsTopicsPage(): Promise<React.JSX.Element> {
  const [session, topics] = await Promise.all([currentSession(), listTopics(true)]);
  const canEdit = session !== undefined && can(session, 'permission.taxonomy.edit');

  const rows = topics.ok ? topics.data : [];
  const active = rows.filter((topic) => topic.status === 'active');
  const merged = rows.filter((topic) => topic.mergedIntoId !== null);

  return (
    <>
      <PageHeader
        title="Interests/Topics"
        description="One vocabulary for profile interests and for the topics groups and events are tagged with. Merging folds a near-duplicate into another topic and carries its assignments; it is the operation this screen exists for."
      />

      {canEdit ? null : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.taxonomy.read</span> and not{' '}
          <span className="font-mono">permission.taxonomy.edit</span>, so this page lists the
          taxonomy and offers no controls.
        </output>
      )}

      <Panel
        title="Topics"
        description={
          topics.ok
            ? `${rows.length} row${rows.length === 1 ? '' : 's'}, of which ${merged.length} merged.`
            : undefined
        }
      >
        {topics.ok ? (
          rows.length === 0 ? (
            <EmptyNotice>
              The topic taxonomy ships empty — no document names a starting vocabulary, and seeding
              one would be writing product copy and shipping it as behaviour. Add the first below.
            </EmptyNotice>
          ) : (
            <div>
              {rows.map((topic) => (
                <TopicRow
                  key={topic.id}
                  topic={topic}
                  mergeTargets={active.filter((candidate) => candidate.id !== topic.id)}
                  canEdit={canEdit}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={topics.reason} />
        )}
      </Panel>

      {canEdit ? (
        <Panel title="Add a topic">
          <CreateTopicForm csrfField={<CsrfField />} />
        </Panel>
      ) : null}
    </>
  );
}
