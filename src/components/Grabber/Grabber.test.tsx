/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { Grabber } from './Grabber';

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

const isButton = (node: ReactTestInstance) => node.props.accessibilityRole === 'button';
// The pressable handle is the node that carries BOTH the tap handler and the
// button role (the bare `Grabber` element also forwards `onPress`, so match on
// both to land on the underlying Pressable).
const isPressableHandle = (node: ReactTestInstance) =>
  typeof node.props.onPress === 'function' && isButton(node);

describe('Grabber', () => {
  it('should render a non-interactive decorative handle by default', () => {
    const tree = render(<Grabber />);

    const buttons = tree.root.findAll(isButton);

    expect(buttons).toHaveLength(0);
  });

  it('should render the fixed variant without an interactive role when not tappable', () => {
    const tree = render(<Grabber fixed />);

    const buttons = tree.root.findAll(isButton);

    expect(buttons).toHaveLength(0);
  });

  it('should run onPress when the handle is tapped', () => {
    const onPress = jest.fn();
    const tree = render(<Grabber fixed onPress={onPress} />);

    const [handle] = tree.root.findAll(isPressableHandle);
    act(() => {
      handle.props.onPress();
    });

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('should expose the tappable handle as a button labelled for screen readers', () => {
    const tree = render(<Grabber fixed onPress={jest.fn()} />);

    const [handle] = tree.root.findAll(isPressableHandle);

    expect(handle.props.accessibilityRole).toBe('button');
    expect(handle.props.accessibilityLabel).toBe('Scroll to top');
  });
});
