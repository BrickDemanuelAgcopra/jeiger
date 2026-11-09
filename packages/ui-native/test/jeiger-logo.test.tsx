/**
 * TASK-231: the phone's logo and mark. Jest draws no SVG and runs no
 * animation loop, so this holds the accessible name (said once), the box the
 * height and aspect give, and that a still logo is drawn whole.
 */
import { JEIGER_LOGO_ASPECT } from '@jeiger/contracts';
import { screen } from '@testing-library/react-native';

import { JeigerLogo, JeigerMark } from '../src/core/JeigerLogo';
import { flattenStyle, renderThemed, THEMES } from './helpers';

describe('JeigerLogo', () => {
  it('says JEIGER once, sized by its height and aspect', async () => {
    await renderThemed(<JeigerLogo height={40} testID="logo" />);
    const logo = screen.getByTestId('logo');
    expect(logo.props.accessibilityLabel).toBe('JEIGER');
    const style = flattenStyle(logo.props.style);
    expect(style.height).toBe(40);
    expect(style.width).toBe(Math.round(40 * JEIGER_LOGO_ASPECT));
  });

  for (const theme of THEMES) {
    it(`renders still under the ${theme} theme`, async () => {
      await renderThemed(<JeigerLogo testID="still" />, { theme });
      expect(screen.getByTestId('still')).toBeOnTheScreen();
    });

    it(`renders animated under the ${theme} theme`, async () => {
      await renderThemed(<JeigerLogo animated testID="moving" />, { theme });
      expect(screen.getByTestId('moving')).toBeOnTheScreen();
    });
  }
});

describe('JeigerMark', () => {
  it('says JEIGER, at the size asked', async () => {
    await renderThemed(<JeigerMark size={24} testID="mark" />);
    const mark = screen.getByTestId('mark');
    expect(mark.props.accessibilityLabel).toBe('JEIGER');
    expect(flattenStyle(mark.props.style).width).toBe(24);
  });
});
