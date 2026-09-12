'use client';

/**
 * The listing's photo gallery (`MED-1`, feature map §17).
 *
 * ## The order is a list of ids, submitted whole
 *
 * `PATCH /galleries/business/:id/order` refuses a partial list, and the API's
 * reason is the right one: applying a subset would silently push whatever it
 * omitted to the end, and a server cannot tell a stale client from a deliberate
 * subset. So the reorder control moves items in local state and posts every id.
 *
 * ## Move buttons, not drag and drop
 *
 * Drag reordering needs a pointer, a drag library and a keyboard fallback that
 * almost nobody implements — and this list is worked on a phone as often as on
 * a desk. Two buttons per row are reachable by tab, announced by name, and work
 * with a thumb. WCAG 2.1 AA is the floor here rather than an afterthought.
 *
 * ## A pending photo stays visible
 *
 * The API widens a gallery for somebody who may manage the entity, so a photo
 * held for moderation is here with a badge. One that vanished after upload
 * looks like a lost file, and the support ticket that follows is about the
 * wrong thing.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { MediaView } from '@jeiger/contracts';
import { Badge, Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { reorderGalleryAction, setCaptionAction } from '@/actions/media.actions';
import { FormMessage } from '@/components/form-message';
import { MediaUploader } from '@/components/media/media-uploader';
import { EmptyNotice } from '@/components/panel';

export function GalleryEditor({
  businessId,
  items,
  csrfField,
}: {
  readonly businessId: string;
  readonly items: readonly MediaView[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('media');
  const tApp = useTranslations('app');
  const [order, setOrder] = useState<readonly string[]>(items.map((item) => item.id));
  const [state, action, pending] = useActionState<
    ActionResult<{ saved: true }> | undefined,
    FormData
  >(reorderGalleryAction, IDLE);

  const byId = new Map(items.map((item) => [item.id, item]));

  return (
    <div className="space-y-6">
      <MediaUploader
        ownerType="business"
        ownerId={businessId}
        label={t('upload')}
        onUploaded={(media) => {
          // Appended locally so it is immediately reorderable; the server's own
          // list arrives on the next revalidation.
          setOrder((current) => [...current, media.id]);
        }}
      />

      {order.length === 0 ? (
        <EmptyNotice>{t('empty')}</EmptyNotice>
      ) : (
        <form action={action} className="space-y-3">
          {csrfField}
          <input type="hidden" name="businessId" value={businessId} />
          {order.map((id) => (
            <input key={id} type="hidden" name="mediaIds" value={id} />
          ))}

          <ul className="space-y-2">
            {order.map((id, index) => {
              const item = byId.get(id);
              return (
                <li
                  key={id}
                  className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2"
                >
                  <span className="min-w-0 flex-1 truncate text-sm">
                    <span className="font-mono text-xs text-foreground-subtle">
                      {id.slice(0, 8)}
                    </span>
                    {item?.caption === null || item?.caption === undefined ? null : (
                      <span className="ml-2">{item.caption}</span>
                    )}
                    {item?.status === 'approved' ? null : (
                      <Badge size="sm" tone="warning" className="ml-2">
                        {t('pending')}
                      </Badge>
                    )}
                  </span>

                  <span className="flex shrink-0 gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={index === 0}
                      aria-label={`${tApp('back')} ${String(index + 1)}`}
                      onClick={() => setOrder((current) => move(current, index, index - 1))}
                    >
                      ↑
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={index === order.length - 1}
                      aria-label={`${tApp('add')} ${String(index + 1)}`}
                      onClick={() => setOrder((current) => move(current, index, index + 1))}
                    >
                      ↓
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>

          <FormMessage state={state} success={tApp('saved')} />
          <Button type="submit" loading={pending}>
            {tApp('save')}
          </Button>
        </form>
      )}

      {items.map((item) => (
        <CaptionForm key={item.id} businessId={businessId} item={item} csrfField={csrfField} />
      ))}
    </div>
  );
}

function CaptionForm({
  businessId,
  item,
  csrfField,
}: {
  readonly businessId: string;
  readonly item: MediaView;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('media');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<{ saved: true }> | undefined,
    FormData
  >(setCaptionAction, IDLE);

  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="mediaId" value={item.id} />
      <label className="min-w-0 flex-1 space-y-1.5">
        <span className="type-label block">{`${t('caption')} · ${item.id.slice(0, 8)}`}</span>
        <input
          name="caption"
          defaultValue={item.caption ?? ''}
          className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
        />
      </label>
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        {tApp('save')}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

/** Move one item, returning a new array. Out-of-range is a no-op. */
function move(list: readonly string[], from: number, to: number): readonly string[] {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item === undefined) return list;
  next.splice(to, 0, item);
  return next;
}
