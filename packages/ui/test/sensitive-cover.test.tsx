import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { SensitiveCover } from '../src/components/sensitive-cover.js';

/**
 * The Private Detector's cover (`MED-1`, feature map §17 row 4).
 *
 * The one property worth a test is the one a snapshot would not catch and a
 * reviewer would read straight past: **the real picture is not in the tree
 * while the cover is up**. A blurred `<img>` is one devtools toggle and one
 * network tab away from being no cover at all, so "it looks blurred" is not
 * the claim — "the bytes have not been requested" is.
 *
 * The rest is the contract a caller relies on: the reveal is a real button
 * with the caller's own words, the blurred preview is hidden from assistive
 * technology because a blurred rectangle is not information, and the actions
 * are rendered in **both** states, because somebody who does not want to look
 * at a photograph is exactly the person most likely to want to report it.
 */

const LABELS = {
  notice: 'This photo may be sensitive.',
  reveal: 'View anyway',
  hidden: 'A photo that may be sensitive.',
};

function renderCover(revealed: boolean, onReveal = vi.fn()) {
  return render(
    <SensitiveCover
      revealed={revealed}
      onReveal={onReveal}
      labels={LABELS}
      previewUrl="https://media.example.test/thumb"
      actions={<button type="button">Report</button>}
    >
      <img src="https://media.example.test/large" alt="A cedar hand plane" />
    </SensitiveCover>,
  );
}

describe('while the cover is up', () => {
  it('does not render the real picture at all', () => {
    const { container } = renderCover(false);

    expect(screen.queryByAltText('A cedar hand plane')).toBeNull();
    const sources = [...container.querySelectorAll('img')].map((img) => img.getAttribute('src'));
    expect(sources).toEqual(['https://media.example.test/thumb']);
  });

  it('hides the blurred preview from assistive technology', () => {
    const { container } = renderCover(false);
    const preview = container.querySelector('img');
    expect(preview?.getAttribute('aria-hidden')).toBe('true');
    expect(preview?.getAttribute('alt')).toBe('');
  });

  it('offers the reveal as a button described by the notice', async () => {
    const onReveal = vi.fn();
    renderCover(false, onReveal);

    const button = screen.getByRole('button', { name: LABELS.reveal });
    const describedBy = button.getAttribute('aria-describedby');
    expect(describedBy).not.toBeNull();
    expect(document.getElementById(describedBy!)?.textContent).toBe(LABELS.notice);

    await userEvent.click(button);
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it('still renders the actions', () => {
    renderCover(false);
    expect(screen.getByRole('button', { name: 'Report' })).toBeTruthy();
  });
});

describe('once it is revealed', () => {
  it('renders the picture and drops the cover', () => {
    renderCover(true);

    expect(screen.getByAltText('A cedar hand plane')).toBeTruthy();
    expect(screen.queryByRole('button', { name: LABELS.reveal })).toBeNull();
    expect(screen.queryByText(LABELS.notice)).toBeNull();
  });

  it('keeps the actions', () => {
    renderCover(true);
    expect(screen.getByRole('button', { name: 'Report' })).toBeTruthy();
  });
});

describe('with no preview to draw', () => {
  it('renders the cover without an image — a video has no thumbnail rung', () => {
    const { container } = render(
      <SensitiveCover revealed={false} onReveal={vi.fn()} labels={LABELS}>
        <img src="https://media.example.test/large" alt="A cedar hand plane" />
      </SensitiveCover>,
    );

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: LABELS.reveal })).toBeTruthy();
  });
});
