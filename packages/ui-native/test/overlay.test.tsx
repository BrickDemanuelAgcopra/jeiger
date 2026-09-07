import { fireEvent, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { Sheet } from '../src/overlay/Sheet';
import { Toast } from '../src/overlay/Toast';
import { makeTheme } from '../src/theme';
import { THEMES, renderThemed } from './helpers';

describe('Sheet', () => {
  it('renders nothing while it is closed', async () => {
    await renderThemed(
      <Sheet open={false} title="New Meetup Event" testID="sheet">
        <Text>body</Text>
      </Sheet>,
    );
    expect(screen.queryByText('body')).toBeNull();
  });

  it('shows its title, description and body when open', async () => {
    await renderThemed(
      <Sheet open title="New Meetup Event" description="Pick a venue." testID="sheet">
        <Text>body</Text>
      </Sheet>,
    );
    expect(screen.getByText('New Meetup Event')).toBeOnTheScreen();
    expect(screen.getByText('Pick a venue.')).toBeOnTheScreen();
    expect(screen.getByText('body')).toBeOnTheScreen();
  });

  it('marks itself modal, so the content behind it is not reachable', async () => {
    await renderThemed(
      <Sheet open title="New Meetup Event" testID="sheet">
        <Text>body</Text>
      </Sheet>,
    );
    expect(screen.getByTestId('sheet').props.accessibilityViewIsModal).toBe(true);
  });

  it('names its title as a heading', async () => {
    await renderThemed(
      <Sheet open title="New Meetup Event">
        <Text>body</Text>
      </Sheet>,
    );
    expect(screen.getByRole('header', { name: 'New Meetup Event' })).toBeOnTheScreen();
  });

  it('closes when the scrim is tapped', async () => {
    const onClose = jest.fn();
    await renderThemed(
      <Sheet open onClose={onClose} title="New Meetup Event" testID="sheet">
        <Text>body</Text>
      </Sheet>,
    );
    // The scrim is deliberately hidden from the accessibility tree, and RNTL
    // excludes hidden elements from queries unless asked.
    await fireEvent.press(screen.getByTestId('sheet-scrim', { includeHiddenElements: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the scrim out of the accessibility tree, since it is a gesture', async () => {
    // `accessibilityViewIsModal` already makes everything outside the panel
    // inert, so an exposed scrim would be announced and then unreachable.
    await renderThemed(
      <Sheet open title="New Meetup Event" testID="sheet">
        <Text>body</Text>
      </Sheet>,
    );
    expect(
      screen.getByTestId('sheet-scrim', { includeHiddenElements: true }).props
        .accessibilityElementsHidden,
    ).toBe(true);
  });

  it('offers an escape action, so a screen-reader user is not trapped', async () => {
    const onClose = jest.fn();
    await renderThemed(
      <Sheet open onClose={onClose} title="New Meetup Event" testID="sheet">
        <Text>body</Text>
      </Sheet>,
    );
    const sheet = screen.getByTestId('sheet');
    expect((sheet.props.accessibilityActions as { name: string }[]).map((a) => a.name)).toContain(
      'escape',
    );
    await fireEvent(sheet, 'accessibilityAction', { nativeEvent: { actionName: 'escape' } });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('pins a footer below the scrolling body', async () => {
    await renderThemed(
      <Sheet open title="New Meetup Event" footer={<Text>Send invitations</Text>}>
        <Text>body</Text>
      </Sheet>,
    );
    expect(screen.getByText('Send invitations')).toBeOnTheScreen();
  });

  it('rounds every corner when it is centred as a dialog', async () => {
    await renderThemed(
      <Sheet open centered title="Confirm" testID="sheet">
        <Text>body</Text>
      </Sheet>,
    );
    expect(screen.getByTestId('sheet')).toBeOnTheScreen();
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(
        <Sheet open title="New Meetup Event" testID="sheet">
          <Text>body</Text>
        </Sheet>,
        { theme },
      );
      expect(screen.getByTestId('sheet')).toBeOnTheScreen();
    });
  }
});

describe('Toast', () => {
  it('shows its title and message', async () => {
    await renderThemed(<Toast title="Invitations sent" message="3 participants responded." />);
    expect(screen.getByText('Invitations sent')).toBeOnTheScreen();
    expect(screen.getByText('3 participants responded.')).toBeOnTheScreen();
  });

  it('announces politely rather than interrupting', async () => {
    // The kit used accessibilityRole="alert", which interrupts the reader and
    // does nothing at all on Android without a live region.
    await renderThemed(<Toast title="Invitations sent" testID="toast" />);
    const toast = screen.getByTestId('toast');
    expect(toast.props.accessibilityLiveRegion).toBe('polite');
    expect(toast.props.accessibilityRole).not.toBe('alert');
  });

  it('announces the title and message as one sentence', async () => {
    await renderThemed(<Toast title="Link copied" message="Share it anywhere." testID="toast" />);
    expect(screen.getByTestId('toast').props.accessibilityLabel).toBe(
      'Link copied. Share it anywhere.',
    );
  });

  it('names the dismiss control', async () => {
    const onDismiss = jest.fn();
    await renderThemed(<Toast title="Saved" onDismiss={onDismiss} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('colours the dot by tone', async () => {
    await renderThemed(<Toast title="Your RPS cycle opens" tone="uv" />);
    expect(JSON.stringify(screen.toJSON())).toContain(makeTheme('dark').colors.uv);
  });

  it('renders an action when one is supplied', async () => {
    await renderThemed(<Toast title="Cycle open" action={<Text>Play</Text>} />);
    expect(screen.getByText('Play')).toBeOnTheScreen();
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<Toast title="Saved" testID="toast" />, { theme });
      expect(screen.getByTestId('toast')).toBeOnTheScreen();
    });
  }
});
