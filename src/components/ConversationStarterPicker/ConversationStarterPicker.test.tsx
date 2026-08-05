/// <reference types="jest" />
import { ScrollView, StyleSheet, View } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { FIRST_NAME_TOKEN } from '@/lib/broadcast';
import {
  CONVERSATION_STARTER_CATEGORIES,
  personalizeStarter,
} from '@/lib/conversation-starters';

import { type Palette } from '@/constants/theme';

import {
  ConversationStarterPicker,
  STARTER_LIST_SCROLL_ID,
  starterListScrollbarCss,
} from './ConversationStarterPicker';

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path so the component
// renders in isolation.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The Custom tab reads/writes the settings-backed custom-starters store. Drive it
// with a stateful in-memory mock so add / edit / delete re-render exactly like the
// real setting-backed hook, without a live SQLite db or App Group container.
jest.mock('@/hooks/use-custom-starters', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react') as typeof import('react');
  return {
    useCustomStarters: () => {
      const [items, setItems] = React.useState<string[]>([]);
      return {
        items,
        add: (text: string) => setItems((prev: string[]) => [...prev, text.trim()]),
        remove: (index: number) =>
          setItems((prev: string[]) => prev.filter((_: string, i: number) => i !== index)),
        update: (index: number, text: string) =>
          setItems((prev: string[]) =>
            prev.map((item: string, i: number) => (i === index ? text.trim() : item)),
          ),
      };
    },
  };
});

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

const byText = (
  tree: TestRenderer.ReactTestRenderer,
  text: string,
): ReactTestInstance | undefined =>
  tree.root.findAll((n) => n.props.children === text)[0];

/** Switch to the user-defined "Custom" tab. */
const openCustomTab = (tree: TestRenderer.ReactTestRenderer): void => {
  act(() => {
    byLabel(tree, 'Custom starters')!.props.onPress();
  });
};

/** Open the inline composer, type `text`, and save it as a new custom starter. */
const addCustomStarter = (tree: TestRenderer.ReactTestRenderer, text: string): void => {
  act(() => {
    byLabel(tree, 'Add your own starter')!.props.onPress();
  });
  const input = byLabel(tree, 'Custom starter text');
  act(() => {
    input!.props.onChangeText(text);
  });
  act(() => {
    byLabel(tree, 'Add starter')!.props.onPress();
  });
};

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

  it('should lay the category tabs out in a wrapping container so the whole tone set is visible without horizontal scrolling', () => {
    const tree = render();

    const wrappingRows = tree.root
      .findAllByType(View)
      .filter((n) => StyleSheet.flatten(n.props.style)?.flexWrap === 'wrap');
    const horizontalScrollers = tree.root
      .findAllByType(ScrollView)
      .filter((n) => n.props.horizontal);

    // A single wrapping row flows the pills onto multiple lines (two on a phone)
    // instead of a single horizontally-scrolling strip.
    expect(wrappingRows).toHaveLength(1);
    expect(horizontalScrollers).toHaveLength(0);
    // Every category tab is present and reachable across the wrapped rows.
    CONVERSATION_STARTER_CATEGORIES.forEach((category) => {
      const tab = byLabel(tree, `${category.label} starters`);

      expect(tab).toBeDefined();
    });
  });

  it('should center the wrapped pills and give the rows vertical breathing room so pills are not clipped', () => {
    const tree = render();

    const wrappingRow = tree.root
      .findAllByType(View)
      .filter((n) => StyleSheet.flatten(n.props.style)?.flexWrap === 'wrap')[0];
    const rowStyle = StyleSheet.flatten(wrappingRow.props.style);

    // Pills are centered on the cross axis with real vertical padding, so the
    // tallest (selected) pill renders fully rather than being cut off.
    expect(rowStyle.flexDirection).toBe('row');
    expect(rowStyle.alignItems).toBe('center');
    expect(rowStyle.paddingVertical).toBeGreaterThanOrEqual(6);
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

  it('should offer a Custom tab at the end of the category row', () => {
    const tree = render();

    const customTab = byLabel(tree, 'Custom starters');

    expect(customTab).toBeDefined();
  });

  it('should show a friendly empty state on the Custom tab when there are none', () => {
    const tree = render();

    openCustomTab(tree);
    const emptyState = byText(tree, 'Add your own go-to openers…');

    expect(emptyState).toBeDefined();
  });

  it('should add a custom starter that persists and appears in the list', () => {
    const tree = render();

    openCustomTab(tree);
    addCustomStarter(tree, 'Long time no talk {firstname}…');

    const preview = personalizeStarter('Long time no talk {firstname}…', '');
    const starterButton = byLabel(tree, `Use starter: ${preview}`);
    const emptyState = byText(tree, 'Add your own go-to openers…');

    expect(starterButton).toBeDefined();
    expect(emptyState).toBeUndefined();
  });

  it('should return the RAW custom starter text (token intact) via onSelect', () => {
    const onSelect = jest.fn();
    const tree = render({ onSelect });

    openCustomTab(tree);
    addCustomStarter(tree, 'Hey {firstname}, coffee soon?');

    const preview = personalizeStarter('Hey {firstname}, coffee soon?', '');
    act(() => {
      byLabel(tree, `Use starter: ${preview}`)!.props.onPress();
    });

    expect(onSelect).toHaveBeenCalledWith('Hey {firstname}, coffee soon?');
  });

  it('should delete a custom starter', () => {
    const tree = render();

    openCustomTab(tree);
    addCustomStarter(tree, 'Delete me please');
    const preview = personalizeStarter('Delete me please', '');
    act(() => {
      byLabel(tree, `Delete custom starter: ${preview}`)!.props.onPress();
    });

    const starterButton = byLabel(tree, `Use starter: ${preview}`);

    expect(starterButton).toBeUndefined();
  });

  it('should scroll only the starter list — the scroll container wraps the list, not the header or tabs', () => {
    const tree = render();

    const scrollers = tree.root.findAllByType(ScrollView).filter((n) => !n.props.horizontal);
    const listScroller = scrollers[0];
    const startersInsideScroller = listScroller
      ? listScroller.findAll(
          (n) =>
            typeof n.props.accessibilityLabel === 'string' &&
            n.props.accessibilityLabel.startsWith('Use starter: '),
        )
      : [];
    const wrappingTabsInsideScroller = listScroller
      ? listScroller
          .findAllByType(View)
          .filter((n) => StyleSheet.flatten(n.props.style)?.flexWrap === 'wrap')
      : [];
    const headingInsideScroller = listScroller
      ? listScroller.findAll((n) => n.props.children === 'Pick something to say')
      : [];

    // Exactly ONE bounded vertical scroll region, and it is the starter list
    // (tagged with the themed-scrollbar id) — so the surrounding sheet chrome
    // never grows its own scrollbar.
    expect(scrollers).toHaveLength(1);
    expect(listScroller?.props.id).toBe(STARTER_LIST_SCROLL_ID);
    // The starters live INSIDE the scroller; the header and category tabs do NOT.
    expect(startersInsideScroller.length).toBeGreaterThan(0);
    expect(wrappingTabsInsideScroller).toHaveLength(0);
    expect(headingInsideScroller).toHaveLength(0);
  });

  it('should theme the starter list scrollbar to the active palette, scoped to the list', () => {
    const palette = { borderStrong: '#AABBCC', muted: '#112233' } as unknown as Palette;

    const css = starterListScrollbarCss(palette);

    // Scoped to the list by its DOM id, and driven by palette tokens (never a
    // hardcoded OS default) so it follows the active light/dark theme.
    expect(css).toContain(`#${STARTER_LIST_SCROLL_ID}`);
    expect(css).toContain('scrollbar-color: #AABBCC transparent');
    expect(css).toContain('background: #AABBCC');
    expect(css).toContain('background: #112233');
  });
});
