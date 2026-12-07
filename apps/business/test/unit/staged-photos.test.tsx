/**
 * Photos chosen on the create screen (TASK-276 · `BIZ-3`): held in order, up
 * to the API's twenty, the first marked as the card's photo.
 */

import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/en.json';
import { MAX_STAGED_PHOTOS, StagedPhotos, stagePhotos } from '@/components/products/staged-photos';

const file = (name: string): File => new File([new Uint8Array(4)], name, { type: 'image/png' });

describe('stagePhotos', () => {
  it('keeps the order chosen and stops at the ceiling', () => {
    const first = stagePhotos([], [file('a.png'), file('b.png')], (f) => `blob:${f.name}`);
    expect(first.map((photo) => photo.file.name)).toEqual(['a.png', 'b.png']);
    const many = Array.from({ length: MAX_STAGED_PHOTOS + 5 }, (_, i) => file(`${String(i)}.png`));
    expect(stagePhotos(first, many, () => 'blob:x')).toHaveLength(MAX_STAGED_PHOTOS);
  });
});

describe('StagedPhotos', () => {
  it('marks the first photo as the main one', () => {
    const photos = stagePhotos([], [file('a.png'), file('b.png')], (f) => `blob:${f.name}`);
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <StagedPhotos photos={photos} onChange={() => {}} disabled={false} />
      </NextIntlClientProvider>,
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getAllByText(messages.products.photoMain)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Remove b.png' })).toBeEnabled();
  });
});
