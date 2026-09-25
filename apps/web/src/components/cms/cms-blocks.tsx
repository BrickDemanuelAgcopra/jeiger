/**
 * A CMS body, block by block (P90b · `CMS-1`; ADR-116 §2).
 *
 * Every block is text drawn through React, so everything an editor typed is
 * escaped and there is no `dangerouslySetInnerHTML` here or anywhere a CMS
 * body is drawn — the model has no HTML field to put in one.
 *
 * A server component: images are `cms` media ids resolved like any other
 * (`cachedImage`), and a picture the Private Detector covered is **dropped**
 * rather than drawn unasked (`drawableUnasked`, q633) — a page body has no
 * room for a cover's controls. A missing image leaves its caption, if any.
 */

import { Button } from '@jeiger/ui';
import type { CmsBlock } from '@jeiger/contracts';

import { CmsLink } from '@/components/cms/cms-link';
import { keyedByContent } from '@/lib/cms-view';
import { cachedImage, drawableUnasked } from '@/lib/server/media';

export async function CmsBlocks({
  blocks,
}: {
  readonly blocks: readonly CmsBlock[];
}): Promise<React.JSX.Element> {
  const imageIds = blocks.flatMap((block) => (block.type === 'image' ? [block.mediaId] : []));
  const images = new Map(
    await Promise.all(
      imageIds.map(async (id) => [id, drawableUnasked(await cachedImage(id))] as const),
    ),
  );

  return (
    <div className="flex flex-col gap-4">
      {keyedByContent(blocks, (block) => JSON.stringify(block)).map(({ key, value: block }) => (
        <Block
          key={key}
          block={block}
          image={block.type === 'image' ? images.get(block.mediaId) : undefined}
        />
      ))}
    </div>
  );
}

function Block({
  block,
  image,
}: {
  readonly block: CmsBlock;
  readonly image: Awaited<ReturnType<typeof cachedImage>>;
}): React.JSX.Element | null {
  switch (block.type) {
    case 'heading': {
      const Tag = `h${String(block.level)}` as 'h2' | 'h3' | 'h4';
      return <Tag className={block.level === 2 ? 'type-h2' : 'type-h3'}>{block.text}</Tag>;
    }
    case 'paragraph': {
      return <p className="whitespace-pre-line leading-relaxed">{block.text}</p>;
    }
    case 'list': {
      const items = keyedByContent(block.items, (item) => item).map(({ key, value }) => (
        <li key={key}>{value}</li>
      ));
      return block.ordered ? (
        <ol className="list-decimal space-y-1 pl-6">{items}</ol>
      ) : (
        <ul className="list-disc space-y-1 pl-6">{items}</ul>
      );
    }
    case 'link': {
      return (
        <p>
          <CmsLink href={block.href} className="underline underline-offset-4">
            {block.label}
          </CmsLink>
        </p>
      );
    }
    case 'cta': {
      return (
        <p>
          <Button asChild>
            <CmsLink href={block.href}>{block.label}</CmsLink>
          </Button>
        </p>
      );
    }
    case 'faq': {
      return (
        <details className="rounded-md border border-border p-4">
          <summary className="cursor-pointer font-semibold">{block.question}</summary>
          <p className="mt-2 whitespace-pre-line">{block.answer}</p>
        </details>
      );
    }
    case 'image': {
      if (image === undefined) {
        return block.caption === null ? null : (
          <p className="text-sm text-foreground-muted">{block.caption}</p>
        );
      }
      return (
        <figure className="flex flex-col gap-2">
          <img
            src={image.url}
            srcSet={image.srcSet}
            sizes="(min-width: 768px) 768px, 100vw"
            width={image.width}
            height={image.height}
            alt={block.alt}
            loading="lazy"
            decoding="async"
            className="h-auto w-full rounded-md"
          />
          {block.caption === null ? null : (
            <figcaption className="text-sm text-foreground-muted">{block.caption}</figcaption>
          )}
        </figure>
      );
    }
  }
}
