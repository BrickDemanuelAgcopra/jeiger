'use client';

/**
 * A page's or a legal document's typed blocks (P90c · `CMS-1`; ADR-116 §2).
 *
 * Seven kinds — heading, paragraph, list, link, image, FAQ pair, call to
 * action — and every field is text: there is no HTML anywhere in the model,
 * so nothing here is a rich-text control and nothing on any surface needs a
 * sanitiser. A link is a path beginning with one "/" or an `https:` URL; the
 * schema refuses anything else, and its message is drawn under the field.
 */

import { useState } from 'react';
import { CMS_BLOCK_TYPES, type CmsBlock, type FieldError, type MediaView } from '@jeiger/contracts';

import { RowErrors, RowTools, SelectField, TextField } from '@/components/cms/fields';
import { MediaPicker } from '@/components/cms/media-picker';
import { cmsErrorsUnder } from '@/lib/cms-consoles';
import { moveItem } from '@/lib/cms-editing';

type BlockType = (typeof CMS_BLOCK_TYPES)[number];

const BLOCK_LABELS: Readonly<Record<BlockType, string>> = {
  heading: 'Heading',
  paragraph: 'Paragraph',
  list: 'List',
  link: 'Link',
  image: 'Image',
  faq: 'Question and answer',
  cta: 'Call to action',
};

/** A new block of a kind, with its text empty for the editor to write. */
export function emptyBlock(type: BlockType): CmsBlock {
  switch (type) {
    case 'heading': {
      return { type, level: 2, text: '' };
    }
    case 'paragraph': {
      return { type, text: '' };
    }
    case 'list': {
      return { type, ordered: false, items: [''] };
    }
    case 'link': {
      return { type, label: '', href: '/' };
    }
    case 'image': {
      return { type, mediaId: '', alt: '', caption: null };
    }
    case 'faq': {
      return { type, question: '', answer: '' };
    }
    case 'cta': {
      return { type, label: '', href: '/' };
    }
  }
}

export function BlocksEditor({
  blocks,
  path,
  errors,
  gallery,
  onChange,
}: {
  readonly blocks: readonly CmsBlock[];
  /** The blocks' body path, e.g. `locales.en.blocks`. */
  readonly path: string;
  readonly errors: readonly FieldError[];
  readonly gallery: readonly MediaView[];
  readonly onChange: (blocks: CmsBlock[]) => void;
}): React.JSX.Element {
  const [adding, setAdding] = useState<BlockType>('paragraph');
  const set = (index: number, block: CmsBlock) => {
    onChange(blocks.map((entry, at) => (at === index ? block : entry)));
  };

  return (
    <section className="grid gap-3" aria-label="Blocks">
      <h4 className="text-sm font-semibold">Blocks</h4>
      {blocks.length === 0 ? (
        <p className="text-sm text-foreground-muted">No blocks yet.</p>
      ) : (
        <ol className="grid gap-3">
          {blocks.map((block, index) => {
            const at = `${path}.${String(index)}`;
            const label = `block ${String(index + 1)} (${BLOCK_LABELS[block.type]})`;
            return (
              <li
                // Blocks have no id; the index is their identity in the document too.
                // eslint-disable-next-line react/no-array-index-key
                key={index}
                className="grid gap-2 rounded-card border border-border p-3"
                data-testid="cms-block"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">
                    {String(index + 1)}. {BLOCK_LABELS[block.type]}
                  </span>
                  <RowTools
                    label={label}
                    index={index}
                    count={blocks.length}
                    onMove={(to) => {
                      onChange(moveItem(blocks, index, to));
                    }}
                    onRemove={() => {
                      onChange(blocks.filter((_, other) => other !== index));
                    }}
                  />
                </div>
                <BlockFields
                  block={block}
                  path={at}
                  errors={errors}
                  gallery={gallery}
                  onChange={(next) => {
                    set(index, next);
                  }}
                />
                <RowErrors errors={cmsErrorsUnder(errors, at)} shown={shownPaths(block, at)} />
              </li>
            );
          })}
        </ol>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <SelectField
          label="New block"
          path={`${path}.new`}
          errors={[]}
          value={adding}
          options={CMS_BLOCK_TYPES.map((value) => ({ value, label: BLOCK_LABELS[value] }))}
          onChange={setAdding}
        />
        <button
          type="button"
          className="rounded border border-border px-3 py-1.5 text-sm hover:bg-surface-muted"
          onClick={() => {
            onChange([...blocks, emptyBlock(adding)]);
          }}
        >
          Add block
        </button>
      </div>
      <RowErrors errors={errors.filter((error) => error.path === path)} shown={[]} />
    </section>
  );
}

/** The paths the block's own controls draw an error for. */
function shownPaths(block: CmsBlock, at: string): string[] {
  const fields: Record<BlockType, readonly string[]> = {
    heading: ['level', 'text'],
    paragraph: ['text'],
    list: [],
    link: ['label', 'href'],
    image: ['mediaId', 'alt', 'caption'],
    faq: ['question', 'answer'],
    cta: ['label', 'href'],
  };
  return fields[block.type].map((field) => `${at}.${field}`);
}

/** A blank control is an empty string here: every block text is required. */
const text = (value: string | null): string => value ?? '';

function BlockFields({
  block,
  path,
  errors,
  gallery,
  onChange,
}: {
  readonly block: CmsBlock;
  readonly path: string;
  readonly errors: readonly FieldError[];
  readonly gallery: readonly MediaView[];
  readonly onChange: (block: CmsBlock) => void;
}): React.JSX.Element {
  switch (block.type) {
    case 'heading': {
      return (
        <div className="grid gap-2 sm:grid-cols-[8rem_1fr]">
          <SelectField
            label="Level"
            path={`${path}.level`}
            errors={errors}
            value={String(block.level) as '2' | '3' | '4'}
            options={[
              { value: '2', label: 'Section' },
              { value: '3', label: 'Subsection' },
              { value: '4', label: 'Minor' },
            ]}
            onChange={(level) => {
              onChange({ ...block, level: Number(level) as 2 | 3 | 4 });
            }}
          />
          <TextField
            label="Heading"
            path={`${path}.text`}
            errors={errors}
            value={block.text}
            onChange={(value) => {
              onChange({ ...block, text: text(value) });
            }}
          />
        </div>
      );
    }
    case 'paragraph': {
      return (
        <TextField
          label="Paragraph"
          multiline
          path={`${path}.text`}
          errors={errors}
          value={block.text}
          onChange={(value) => {
            onChange({ ...block, text: text(value) });
          }}
        />
      );
    }
    case 'list': {
      return (
        <div className="grid gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={block.ordered}
              onChange={(event) => {
                onChange({ ...block, ordered: event.target.checked });
              }}
            />
            Numbered
          </label>
          <TextField
            label="Items, one per line"
            multiline
            path={`${path}.items`}
            errors={errors}
            value={block.items.join('\n')}
            onChange={(value) => {
              onChange({ ...block, items: text(value).split('\n') });
            }}
          />
        </div>
      );
    }
    case 'link':
    case 'cta': {
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <TextField
            label={block.type === 'cta' ? 'Button label' : 'Link text'}
            path={`${path}.label`}
            errors={errors}
            value={block.label}
            onChange={(value) => {
              onChange({ ...block, label: text(value) });
            }}
          />
          <TextField
            label="Goes to"
            hint="A path like /events, or an https:// address."
            mono
            path={`${path}.href`}
            errors={errors}
            value={block.href}
            onChange={(value) => {
              onChange({ ...block, href: text(value) });
            }}
          />
        </div>
      );
    }
    case 'image': {
      return (
        <div className="grid gap-2">
          <MediaPicker
            label="Picture"
            path={`${path}.mediaId`}
            errors={errors}
            value={block.mediaId === '' ? null : block.mediaId}
            gallery={gallery}
            onChange={(value) => {
              onChange({ ...block, mediaId: value ?? '' });
            }}
          />
          <TextField
            label="Alternative text"
            hint="Leave blank only for a decorative picture."
            path={`${path}.alt`}
            errors={errors}
            value={block.alt}
            onChange={(value) => {
              onChange({ ...block, alt: text(value) });
            }}
          />
          <TextField
            label="Caption (optional)"
            nullable
            path={`${path}.caption`}
            errors={errors}
            value={block.caption}
            onChange={(value) => {
              onChange({ ...block, caption: value });
            }}
          />
        </div>
      );
    }
    case 'faq': {
      return (
        <div className="grid gap-2">
          <TextField
            label="Question"
            path={`${path}.question`}
            errors={errors}
            value={block.question}
            onChange={(value) => {
              onChange({ ...block, question: text(value) });
            }}
          />
          <TextField
            label="Answer"
            multiline
            path={`${path}.answer`}
            errors={errors}
            value={block.answer}
            onChange={(value) => {
              onChange({ ...block, answer: text(value) });
            }}
          />
        </div>
      );
    }
  }
}
