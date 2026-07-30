/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { EMAIL_CLIENTS } from '@/lib/email-client';

import { EmailClientPicker } from './EmailClientPicker';

// On web the picker renders through the desktop-only Popover, whose native stub
// (resolved under Jest) renders nothing. Mock it to pass its children through so
// the web option list is inspectable.
jest.mock('@/components/Popover', () => {
  const ReactActual = require('react');
  const { View } = require('react-native');
  return {
    Popover: ({ children }: { children: React.ReactNode }) => ReactActual.createElement(View, null, children),
  };
});

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path so the component
// renders in isolation.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(
  props: Partial<React.ComponentProps<typeof EmailClientPicker>> = {},
): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <EmailClientPicker
        visible={props.visible ?? true}
        selectedId={props.selectedId}
        onSelect={props.onSelect ?? jest.fn()}
        onCancel={props.onCancel ?? jest.fn()}
      />,
    );
  });
  return tree;
}

const byLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll((n) => n.props.accessibilityLabel === label)[0];

describe('EmailClientPicker', () => {
  it('should render a row for every curated email client', () => {
    const tree = render();

    EMAIL_CLIENTS.forEach((client) => {
      const row = byLabel(tree, `Use ${client.name}`);

      expect(row).toBeDefined();
    });
  });

  it('should mark only the selected client as selected', () => {
    const tree = render({ selectedId: 'gmail' });

    const gmail = byLabel(tree, 'Use Gmail');
    const apple = byLabel(tree, 'Use Apple Mail');

    expect(gmail?.props.accessibilityState.selected).toBe(true);
    expect(apple?.props.accessibilityState.selected).toBe(false);
  });

  it('should call onSelect with the tapped client id', () => {
    const onSelect = jest.fn();
    const tree = render({ onSelect });

    const outlook = byLabel(tree, 'Use Outlook');
    act(() => {
      outlook!.props.onPress();
    });

    expect(onSelect).toHaveBeenCalledWith('outlook');
  });

  it('should call onCancel when the Cancel control is tapped', () => {
    const onCancel = jest.fn();
    const tree = render({ onCancel });

    const cancel = byLabel(tree, 'Cancel');
    act(() => {
      cancel!.props.onPress();
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('should call onCancel when the backdrop is tapped', () => {
    const onCancel = jest.fn();
    const tree = render({ onCancel });

    const backdrop = byLabel(tree, 'Dismiss');
    act(() => {
      backdrop!.props.onPress();
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('EmailClientPicker on web/desktop', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should show only Apple Mail, Gmail, and Outlook on web', () => {
    Platform.OS = 'web';

    const tree = render();

    expect(byLabel(tree, 'Use Apple Mail')).toBeDefined();
    expect(byLabel(tree, 'Use Gmail')).toBeDefined();
    expect(byLabel(tree, 'Use Outlook')).toBeDefined();
    expect(byLabel(tree, 'Use Spark')).toBeUndefined();
    expect(byLabel(tree, 'Use Yahoo Mail')).toBeUndefined();
    expect(byLabel(tree, 'Use Proton Mail')).toBeUndefined();
  });
});
