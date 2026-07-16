/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { ReachOutMenu } from './ReachOutMenu';

// The menu reads theme-aware styles via `use-theme`, which transitively pulls in
// the SQLite-backed circle registry; stub the db to the no-db path so these
// tests don't need a native binding. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(
  props: Partial<React.ComponentProps<typeof ReachOutMenu>> = {},
): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <ReachOutMenu
        channel={props.channel ?? 'text'}
        name={props.name ?? 'Jane'}
        onStarter={props.onStarter ?? jest.fn()}
        onSend={props.onSend ?? jest.fn()}
        onCompose={props.onCompose}
        onCancel={props.onCancel ?? jest.fn()}
      />,
    );
  });
  return tree;
}

const button = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  )[0];

describe('ReachOutMenu', () => {
  it('should invoke onStarter when the conversation-starter action is pressed', () => {
    const onStarter = jest.fn();
    const tree = render({ channel: 'text', onStarter });

    act(() => {
      button(tree, 'Pick a conversation starter')!.props.onPress();
    });

    expect(onStarter).toHaveBeenCalledTimes(1);
  });

  it('should offer the in-app composer for text and invoke onCompose', () => {
    const onCompose = jest.fn();
    const tree = render({ channel: 'text', onCompose });

    const compose = button(tree, 'Compose with a photo');
    act(() => {
      compose!.props.onPress();
    });

    expect(compose).toBeDefined();
    expect(onCompose).toHaveBeenCalledTimes(1);
  });

  it('should omit the composer action for email', () => {
    const tree = render({ channel: 'email', onCompose: undefined });

    const compose = button(tree, 'Compose with a photo');
    const starter = button(tree, 'Pick a conversation starter');

    expect(compose).toBeUndefined();
    expect(starter).toBeDefined();
  });

  it('should invoke onSend when the direct-send action is pressed', () => {
    const onSend = jest.fn();
    const tree = render({ channel: 'email', onSend });

    act(() => {
      button(tree, 'Start a new email')!.props.onPress();
    });

    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('should invoke onCancel when the Cancel control is pressed', () => {
    const onCancel = jest.fn();
    const tree = render({ channel: 'text', onCancel });

    act(() => {
      button(tree, 'Cancel')!.props.onPress();
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
