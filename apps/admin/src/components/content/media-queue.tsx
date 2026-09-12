/**
 * The media moderation queue (`MED-1`, feature map §17, §40).
 *
 * One queue, two ways in: *Content ▸ Photos/Videos* and *Profiles ▸ Media*.
 * A second queue for profile photographs would let one of them starve while
 * somebody worked the other, and the pipeline that fills both is the same.
 * The `from` path is what a decision refreshes, so the moderator's own view
 * updates rather than the other one.
 *
 * ## `rejected` is offered as a filter, not hidden behind one
 *
 * Reading what the automated pipeline turned down is the only way anybody finds
 * out a rule is too aggressive. `MED-1`'s Private Detector and the image checks
 * refuse things with no human in the loop; this is the loop.
 */

import { Button, Select } from '@jeiger/ui';
import { MEDIA_STATUSES, type MediaStatus } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { MediaCard } from '@/components/content/media-card';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { mediaQueue, previewUrl } from '@/lib/server/content';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';

export async function MediaQueue({
  status,
  from,
}: {
  readonly status: MediaStatus;
  /** This screen's own path, so a decision refreshes the view it was made on. */
  readonly from: string;
}): Promise<React.JSX.Element> {
  const [session, queue] = await Promise.all([currentSession(), mediaQueue({ status })]);
  const canModerate = session !== undefined && can(session, 'permission.content.moderate');

  return (
    <>
      <Panel
        title="Queue"
        description="Oldest first, so nothing starves. Signed preview URLs are short-lived — reload if an image stops loading."
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status}
              options={MEDIA_STATUSES.map((value) => ({ value, label: value }))}
            />
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
          </form>
        }
      >
        {queue.ok ? (
          queue.data.items.length === 0 ? (
            <EmptyNotice>
              {status === 'pending'
                ? 'Nothing is waiting. That is the state this queue should normally be in.'
                : `No ${status} items.`}
            </EmptyNotice>
          ) : (
            <>
              <p className="pb-3 text-sm text-foreground-muted">
                {pageSummary(queue.data.items.length, queue.data.total, 'items')}
              </p>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {queue.data.items.map((item) => (
                  <MediaCard
                    key={item.id}
                    item={item}
                    preview={previewUrl(item)}
                    canModerate={canModerate}
                    from={from}
                    csrfField={<CsrfField />}
                  />
                ))}
              </div>
            </>
          )
        ) : (
          <ReadNotice reason={queue.reason} />
        )}
      </Panel>

      {canModerate ? null : (
        <output className="block text-sm text-foreground-muted">
          You do not hold <span className="font-mono">permission.content.moderate</span>, so this
          queue is shown and offers no decisions.
        </output>
      )}
    </>
  );
}
