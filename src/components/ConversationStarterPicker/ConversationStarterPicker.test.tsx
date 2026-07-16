/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { CONVERSATION_STARTER_CATEGORIES } from '@/lib/conversation-starters';

import { ConversationStarterPicker } from './ConversationStarterPicker';

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path so the component
// renders in isolation.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(
  props: Partial<React.ComponentProps<typeof ConversationStarterPicker>> = {},
): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <ConversationStarterPicker
        visible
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

// Count DISTINCT accessibility labels with the given prefix. A Pressable renders
// its label onto both the composite and its host node, so findAll returns
// multiple instances per button — dedupe by label to count actual buttons.
const uniqueLabelsWithPrefix = (
  tree: TestRenderer.ReactTestRenderer,
  prefix: string,
): Set<string> =>
  new Set(
    tree.root
      .findAll(
        (n) =>
          typeof n.props.accessibilityLabel === 'string' &&
          n.props.accessibilityLabel.startsWith(prefix),
      )
      .map((n) => n.props.accessibilityLabel as string),
  );

describe('ConversationStarterPicker', () => {
  it('should render a tab for every category', () => {
    const tree = render();

    CONVERSATION_STARTER_CATEGORIES.forEach((category) => {
      const tab = byLabel(tree, `${category.label} starters`);

      expect(tab).toBeDefined();
    });
  });

  it('should list the first category’s starters by default', () => {
    const tree = render();

    const firstCategory = CONVERSATION_STARTER_CATEGORIES[0];
    const starterLabels = uniqueLabelsWithPrefix(tree, 'Use starter: ');

    expect(starterLabels.size).toBe(firstCategory.starters.length);
  });

  it('should return the raw starter template when a starter is tapped', () => {
    const onSelect = jest.fn();
    const tree = render({ onSelect });

    const firstStarter = CONVERSATION_STARTER_CATEGORIES[0].starters[0];
    const starterButton = byLabel(tree, `Use starter: ${firstStarter}`);
    act(() => {
      starterButton!.props.onPress();
    });

    expect(onSelect).toHaveBeenCalledWith(firstStarter);
  });

  it('should swap the visible starters when another category is selected', () => {
    const tree = render();

    const secondCategory = CONVERSATION_STARTER_CATEGORIES[1];
    const tab = byLabel(tree, `${secondCategory.label} starters`);
    act(() => {
      tab!.props.onPress();
    });

    const secondStarter = secondCategory.starters[0];
    const starterButton = byLabel(tree, `Use starter: ${secondStarter}`);

    expect(starterButton).toBeDefined();
  });

  it('should invoke onCancel when the Cancel control is tapped', () => {
    const onCancel = jest.fn();
    const tree = render({ onCancel });

    const cancel = byLabel(tree, 'Cancel');
    act(() => {
      cancel!.props.onPress();
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
