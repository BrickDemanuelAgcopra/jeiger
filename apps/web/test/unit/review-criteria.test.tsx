/**
 * TASK-243h (`REV-4`): the composer offers the golf or bowling criteria the
 * writer's booking opens (with the right hint for played vs cancelled), and
 * every criterion is worded in both languages.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GOLF_REVIEW_CRITERIA, REVIEW_CRITERIA } from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

vi.mock('@/actions/review.actions', () => ({ writeReview: vi.fn() }));

const { ReviewComposer } = await import('@/components/reviews/review-composer');

afterEach(cleanup);

const BUSINESS = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';

function draw(criteria?: { criteria: (typeof REVIEW_CRITERIA)[number][]; played: boolean }) {
  return render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <ReviewComposer
        csrf="x"
        entityType="business"
        entityId={BUSINESS}
        existing={null}
        returnTo="/biz/x/reviews"
        {...(criteria === undefined ? {} : { criteria })}
      />
    </NextIntlClientProvider>,
  );
}

describe('sport review criteria in the composer (TASK-243h)', () => {
  it('words every criterion in English and Spanish', () => {
    for (const messages of [en, es]) {
      const names = messages.reviews.criteria.names as Record<string, string>;
      for (const key of REVIEW_CRITERIA) expect(names[key]).toBeTruthy();
    }
  });

  it('offers the golf criteria after a played golf booking', () => {
    draw({ criteria: [...GOLF_REVIEW_CRITERIA], played: true });
    expect(screen.getByTestId('review-criteria')).toBeTruthy();
    expect(screen.getByLabelText('Greens')).toBeTruthy();
    expect(screen.getByLabelText('Pace of play')).toBeTruthy();
    expect(screen.getByText(en.reviews.criteria.playedHint)).toBeTruthy();
  });

  it('says a cancelled booking rates only the service', () => {
    draw({ criteria: ['staff', 'booking_accuracy'], played: false });
    expect(screen.getByText(en.reviews.criteria.serviceHint)).toBeTruthy();
    expect(screen.queryByLabelText('Greens')).toBeNull();
  });

  it('draws no criteria when none are open', () => {
    draw();
    expect(screen.queryByTestId('review-criteria')).toBeNull();
  });
});
