/**
 * TASK-117u4 · ADR-012: liquid glass on every screen.
 *
 * The owner (2026-10-21): "Roll this out and implement in all the pages of web
 * and mobile versions." Single panels are `GlassSurface` inside the screen's
 * `GlassScene`, per-item rows are `Card variant="glass"` (translucent, no blur
 * per row), chips are the design system's glass `Tag` and stepper buttons its
 * `IconButton`. These sweeps hold the rule so a new screen cannot bring back a
 * solid panel; the render cases hold the roles, names, states and testIDs the
 * conversion kept. Jest renders no blur; the device run shows it.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';

import { Chip, PartyStepper } from '@/components/restaurant/parts';

const root = join(__dirname, '..');
const hidden = { includeHiddenElements: true } as const;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith('.tsx') && !path.endsWith('.test.tsx') ? [path] : [];
  });
}

const files = [...sources(join(root, 'app')), ...sources(join(root, 'src', 'components'))].map(
  (path) => ({
    path: relative(root, path).replaceAll('\\', '/'),
    text: readFileSync(path, 'utf8'),
  }),
);

/** Every `<Card …>` opening tag, braces balanced so an arrow's `>` does not end it. */
function cardTags(text: string): string[] {
  const tags: string[] = [];
  for (const match of text.matchAll(/<Card\b/g)) {
    let depth = 0;
    let at = match.index + match[0].length;
    for (; at < text.length; at += 1) {
      const ch = text[at];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      else if (ch === '>' && depth === 0) break;
    }
    tags.push(text.slice(match.index, at + 1));
  }
  return tags;
}

/**
 * The solid fills that stay, each with its reason: an input or a picker
 * (inputs stay solid), a photo or media frame, the RPS arena's HUD, an inset
 * inside a glass panel or row (no glass in glass), and a progress track.
 */
const SOLID_ALLOWED: Readonly<Record<string, string>> = {
  'app/(tabs)/profile.tsx': 'the completeness progress track',
  'app/dating/liked-you.tsx': 'the blurred Liked You placeholders',
  'app/events/[eventId]/responses.tsx': 'a negotiation round inset inside a glass row',
  'app/gifts/received/[giftId].tsx': 'the redeem code inset inside a glass panel',
  'app/products/[productId].tsx': 'the photo frame of a related business',
  'app/vouchers.tsx': 'the voucher code inset inside a glass row',
  'src/components/ProfileVideo.tsx': 'the Play pill over the video poster frame',
  'src/components/calls/CallScreens.tsx': 'the video frame',
  'src/components/dating/PersonCardView.tsx': 'the person photo card',
  'src/components/forms/DateTimeField.tsx': 'an input',
  'src/components/forms/EntityPicker.tsx': 'an input and its list',
  'src/components/messaging/MatchChatPanel.tsx': 'Opening Moves insets inside the chat panel',
  'src/components/play/PlayArena.tsx': 'the arena HUD pills',
  'src/components/products/PhotoHero.tsx': 'the product photo frame',
  'src/components/profile/AiInsights.tsx': 'an image placeholder',
  'src/components/services/ProjectPhotos.tsx': 'a photo placeholder',
};

describe('no solid panel is left on a phone screen', () => {
  it('draws every Card as glass — a row; a single panel is a GlassSurface', () => {
    const solid = files.flatMap(({ path, text }) =>
      cardTags(text)
        .filter((tag) => !tag.includes('variant="glass"'))
        .map((tag) => `${path}: ${tag.slice(0, 60)}`),
    );
    expect(solid).toStrictEqual([]);
  });

  it('keeps a solid surface fill only where the list above says why', () => {
    const offenders = files
      .filter(({ text }) => /backgroundColor: theme\.colors\.surface/.test(text))
      .map(({ path }) => path)
      .filter((path) => SOLID_ALLOWED[path] === undefined);
    expect(offenders).toStrictEqual([]);
    // …and the list may only shrink: every entry still has its fill.
    for (const path of Object.keys(SOLID_ALLOWED)) {
      expect(files.find((file) => file.path === path)?.text).toMatch(
        /backgroundColor: theme\.colors\.surface/,
      );
    }
  });

  it('draws the dating sections and the restaurant chips with the glass Tag', () => {
    const dating = files.find(({ path }) => path === 'src/components/dating/parts.tsx')?.text ?? '';
    const tabs = dating.slice(dating.indexOf('export function DatingTabs'));
    expect(tabs.slice(0, tabs.indexOf('export function', 10))).toContain('<Tag');
    expect(tabs).toContain('accessibilityRole="tab"');
    const parts =
      files.find(({ path }) => path === 'src/components/restaurant/parts.tsx')?.text ?? '';
    expect(parts).not.toContain('<Pressable');
  });

  it('lets the dating sections sit on the glass scene, not the navigator card colour', () => {
    const layout = files.find(({ path }) => path === 'app/dating/_layout.tsx')?.text ?? '';
    expect(layout).toMatch(/contentStyle: \{ backgroundColor: 'transparent' \}/);
  });
});

describe('the restaurant chip and stepper on glass', () => {
  it('keeps the chip name, state and testID on the glass Tag', async () => {
    const onPress = jest.fn();
    const view = await render(
      <ThemeProvider initial="light">
        <Chip label="19:30" selected onPress={onPress} accessibilityLabel="At 19:30" testID="t" />
      </ThemeProvider>,
    );
    const chip = screen.getByRole('button', { name: 'At 19:30' });
    expect(chip.props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('t-material', hidden)).toBeTruthy();
    await fireEvent.press(chip);
    expect(onPress).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('keeps the stepper buttons, their names, disabled ends and testIDs', async () => {
    const onChange = jest.fn();
    const view = await render(
      <ThemeProvider initial="dark">
        <PartyStepper value={1} min={1} max={4} onChange={onChange} testID="party" />
      </ThemeProvider>,
    );
    expect(
      screen.getByRole('button', { name: 'One fewer' }).props.accessibilityState,
    ).toMatchObject({ disabled: true });
    expect(screen.getByTestId('party-less-material', hidden)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('party-more'));
    expect(onChange).toHaveBeenCalledWith(2);
    await view.unmount();
  });
});
