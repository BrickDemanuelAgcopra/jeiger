/**
 * PRD §12 q453 — a `mode` refusal that names a missing photo verification is
 * drawn as "verify your photo", linking verification, rather than "turn Date
 * Mode on" to somebody whose switch is already on. A plain `mode` refusal keeps
 * the settings sentence.
 */

import { dateModeRequirementOf, VERIFICATION_DEEP_LINK } from '@jeiger/contracts';
import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it } from 'vitest';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

import { RefusedSection } from '@/components/dating/dating-header';
import type { Refused } from '@/lib/server/dating';

afterEach(cleanup);

function draw(refused: Refused): void {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <RefusedSection refused={refused} feature="the deck" />
    </NextIntlClientProvider>,
  );
}

const base = { refused: true, status: 403, reason: 'mode', message: 'x' } as const;

describe('RefusedSection (q453)', () => {
  it('links verification when the refusal requires a photo verification', () => {
    draw({ ...base, requires: 'photo_verification' });
    const link = screen.getByRole('link', { name: en.dating.modeNeedsVerificationLink });
    expect(link.getAttribute('href')).toBe(VERIFICATION_DEEP_LINK);
    expect(screen.queryByTestId('mode-off')).toBeNull();
  });

  it('keeps the settings sentence for a plain mode refusal', () => {
    draw({ ...base });
    expect(screen.getByTestId('mode-off')).toBeTruthy();
    expect(screen.queryByTestId('mode-needs-verification')).toBeNull();
  });

  it('reads requires only when it is a catalogued requirement', () => {
    expect(dateModeRequirementOf({ reason: 'mode', requires: 'photo_verification' })).toBe(
      'photo_verification',
    );
    expect(dateModeRequirementOf({ reason: 'mode', requires: 'a_passport' })).toBeUndefined();
    expect(dateModeRequirementOf({ reason: 'mode' })).toBeUndefined();
    expect(dateModeRequirementOf(undefined)).toBeUndefined();
  });

  it('has the sentence in every language', () => {
    for (const messages of [en, es]) {
      expect(messages.dating.modeNeedsVerification).toBeTruthy();
      expect(messages.dating.modeNeedsVerificationLink).toBeTruthy();
    }
  });
});
