/**
 * The Invitation Style on the phone (TASK-172 · `EVT-15`): the style's own
 * colours and computed text colour, the artwork or the uploaded poster, and
 * the title as the banner's header.
 */

import type { InvitationPoster } from '@jeiger/contracts';
import { screen } from '@testing-library/react-native';

import { InvitationStyleBanner } from '../src/commerce/InvitationStyleBanner';
import { renderThemed } from './helpers';

const look = (poster: InvitationPoster) =>
  ({
    poster,
    background: '#1e1b4b',
    accent: '#a5b4fc',
    foreground: '#ffffff',
    font: 'classic',
  }) as const;

describe('InvitationStyleBanner', () => {
  it('draws the style’s background and computed text colour, with the title as a header', async () => {
    await renderThemed(
      <InvitationStyleBanner
        look={look({ kind: 'art', art: 'candles' })}
        title="Supper club"
        posterLabel="Poster"
      />,
    );
    const banner = screen.getByTestId('invitation-style');
    expect(banner).toHaveStyle({ backgroundColor: '#1e1b4b' });
    const title = screen.getByRole('header', { name: 'Supper club' });
    expect(title).toHaveStyle({ color: '#ffffff' });
    // Artwork is decorative: hidden from the screen reader, drawn all the same.
    expect(screen.getByTestId('invitation-art', { includeHiddenElements: true })).toBeTruthy();
  });

  it('shows an uploaded poster’s still, labelled', async () => {
    await renderThemed(
      <InvitationStyleBanner
        look={look({
          kind: 'media',
          mediaId: '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d',
          url: 'https://cdn.example.test/p/medium.webp',
          animatedUrl: 'https://cdn.example.test/p/animated.webp',
        })}
        title="Supper club"
        posterLabel="Poster for Supper club"
      />,
    );
    const poster = screen.getByLabelText('Poster for Supper club');
    expect(poster.props.source).toEqual({ uri: 'https://cdn.example.test/p/medium.webp' });
  });

  it('draws no poster when the style has none', async () => {
    await renderThemed(
      <InvitationStyleBanner
        look={look({ kind: 'none' })}
        title="Supper club"
        posterLabel="Poster"
      />,
    );
    expect(screen.queryByTestId('invitation-poster')).toBeNull();
    expect(screen.queryByTestId('invitation-art', { includeHiddenElements: true })).toBeNull();
  });
});
