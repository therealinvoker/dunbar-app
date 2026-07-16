/// <reference types="jest" />
import { ScrollView, StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { FIRST_NAME_TOKEN } from '@/lib/broadcast';
import {
  CONVERSATION_STARTER_CATEGORIES,
  personalizeStarter,
} from '@/lib/conversation-starters';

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
        previewName={props.previewName}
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

// The first starter that carries the {firstname} token, so preview assertions
// exercise real substitution rather than a token-free line.
const TOKENED_STARTER = CONVERSATION_STARTER_CATEGORIES[0].starters.find((s) =>
  s.includes(FIRST_NAME_TOKEN),
) as string;

describe('ConversationStarterPicker', () => {
  it('should render a tab for every category', () => {
    const tree = render();

    CONVERSATION_STARTER_CATEGORIES.forEach((category) => {
      const tab = byLabel(tree, `${category.label} starters`);

      expect(tab).toBeDefined();
    });
  });

  it('should place the category tabs in a horizontal ScrollView so every category is reachable', () => {
    const tree = render();

    const horizontalScrollers = tree.root
      .findAllByType(ScrollView)
      .filter((n) => n.props.horizontal);
    const tabButtons = uniqueLabelsWithPrefix(tree, '').size;

    // A single horizontal scroller holds the category pills so none are clipped.
    expect(horizontalScrollers).toHaveLength(1);
    expect(tabButtons).toBeGreaterThan(0);
    // Every category tab is present and reachable inside the scroller.
    CONVERSATION_STARTER_CATEGORIES.forEach((category) => {
      expect(byLabel(tree, `${category.label} starters`)).toBeDefined();
    });
  });

  it('should give the horizontal category row vertical breathing room so pills are not clipped', () => {
    const tree = render();

    const horizontal = tree.root.findAllByType(ScrollView).filter((n) => n.props.horizontal)[0];
    const contentStyle = StyleSheet.flatten(horizontal.props.contentContainerStyle);

    // Pills are centered on the cross axis with real vertical padding, so the
    // tallest (selected) pill renders fully rather than being cut off.
    expect(contentStyle.alignItems).toBe('center');
    expect(contentStyle.paddingVertical).toBeGreaterThanOrEqual(6);
  });

  it('should list the first category’s starters by default', () => {
    const tree = render();

    const firstCategory = CONVERSATION_STARTER_CATEGORIES[0];
    const starterLabels = uniqueLabelsWithPrefix(tree, 'Use starter: ');

    expect(starterLabels.size).toBe(firstCategory.starters.length);
  });

  it('should render the preview with the fallback name, never the literal token', () => {
    const tree = render();

    const fallbackPreview = personalizeStarter(TOKENED_STARTER, '');
    const starterButton = byLabel(tree, `Use starter: ${fallbackPreview}`);
    const anyLiteralToken = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.includes(FIRST_NAME_TOKEN),
    );

    expect(starterButton).toBeDefined();
    expect(fallbackPreview).not.toContain(FIRST_NAME_TOKEN);
    expect(anyLiteralToken).toHaveLength(0);
  });

  it('should resolve the preview with a provided previewName', () => {
    const tree = render({ previewName: 'Jane Doe' });

    const namedPreview = personalizeStarter(TOKENED_STARTER, 'Jane Doe');
    const starterButton = byLabel(tree, `Use starter: ${namedPreview}`);

    expect(namedPreview).toContain('Jane');
    expect(starterButton).toBeDefined();
  });

  it('should return the RAW starter template (token intact) when a starter is tapped', () => {
    const onSelect = jest.fn();
    const tree = render({ onSelect });

    const preview = personalizeStarter(TOKENED_STARTER, '');
    const starterButton = byLabel(tree, `Use starter: ${preview}`);
    act(() => {
      starterButton!.props.onPress();
    });

    expect(onSelect).toHaveBeenCalledWith(TOKENED_STARTER);
    expect(TOKENED_STARTER).toContain(FIRST_NAME_TOKEN);
  });

  it('should swap the visible starters when another category is selected', () => {
    const tree = render();

    const secondCategory = CONVERSATION_STARTER_CATEGORIES[1];
    const tab = byLabel(tree, `${secondCategory.label} starters`);
    act(() => {
      tab!.props.onPress();
    });

    const secondStarter = secondCategory.starters[0];
    const preview = personalizeStarter(secondStarter, '');
    const starterButton = byLabel(tree, `Use starter: ${preview}`);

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
