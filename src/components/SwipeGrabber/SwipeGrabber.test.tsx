/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { SwipeGrabber } from './SwipeGrabber';

// The theme hook (via the repository) imports the SQLite-backed db at load
// time, which has no native binding under Jest. Stub it to the no-db path
// (matching web) so the component can render in isolation. `jest.mock` is
// hoisted above the imports by babel, so the stub is in place before they load.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

/**
 * The repo renders components via `react-test-renderer` (bundled with
 * `jest-expo`); there is no React Testing Library or jsdom, so a11y is asserted
 * on the rendered accessibility props rather than with jest-axe (a web/DOM-only
 * tool that can't inspect React Native's native tree).
 */
function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

const hasA11yProps = (node: ReactTestInstance) =>
  node.props.accessibilityElementsHidden === true &&
  node.props.importantForAccessibility === 'no-hide-descendants';

describe('SwipeGrabber', () => {
  it('should render a decorative bar', () => {
    const tree = render(<SwipeGrabber />);

    const bars = tree.root.findAllByType(SwipeGrabber);

    expect(bars).toHaveLength(1);
  });

  it('should not expose any interactive role (purely decorative)', () => {
    const tree = render(<SwipeGrabber />);

    const buttons = tree.root.findAll((n) => n.props.accessibilityRole === 'button');

    expect(buttons).toHaveLength(0);
  });

  it('should hide itself from screen readers and not block touches', () => {
    const tree = render(<SwipeGrabber />);

    const [bar] = tree.root.findAll(hasA11yProps);

    expect(bar).toBeDefined();
    expect(bar.props.pointerEvents).toBe('none');
  });
});
