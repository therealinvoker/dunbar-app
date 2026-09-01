/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { TODAY_VIEW_SETTING } from '@/components/Today/TodayViewToggle';

import Today from './today';

// The Today tab is a thin wrapper: it persists the Cards/Stream choice and routes between the two
// views. We stub both views (their full behaviour is covered by ClassicToday.test.tsx and
// TodayStream.test.tsx) with markers that also re-render whatever `viewToggle` they were handed, so the
// REAL toggle is present and pressable in the tree. `useSetting` and `setSetting` are the only other
// seams the wrapper touches.

// The real toggle reaches through Text → theme → circles → the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path, exactly as the view tests do.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockSetSetting = jest.fn();
const mockSettingRef: { value: string | undefined } = { value: undefined };

jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: () => mockSettingRef.value,
}));

jest.mock('@/data/repository', () => ({
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
}));

jest.mock('@/components/Today/ClassicToday', () => {
  const React = require('react');
  const { View, Text } = require('react-native');
  return {
    __esModule: true,
    default: ({ viewToggle }: { viewToggle?: unknown }) =>
      React.createElement(
        View,
        { testID: 'classic-today' },
        viewToggle as never,
        React.createElement(Text, null, 'CLASSIC'),
      ),
  };
});

jest.mock('@/components/Today/TodayStream/TodayStream', () => {
  const React = require('react');
  const { View, Text } = require('react-native');
  return {
    __esModule: true,
    default: ({ viewToggle }: { viewToggle?: unknown }) =>
      React.createElement(
        View,
        { testID: 'today-stream' },
        viewToggle as never,
        React.createElement(Text, null, 'STREAM'),
      ),
  };
});

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<Today />);
  });
  return tree;
}

function has(tree: TestRenderer.ReactTestRenderer, testID: string): boolean {
  return tree.root.findAll((n) => n.props.testID === testID).length > 0;
}

function pressByLabel(tree: TestRenderer.ReactTestRenderer, label: string): void {
  const node = tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  )[0];
  act(() => {
    node.props.onPress();
  });
}

describe('Today tab wrapper (Cards ⇄ Stream)', () => {
  beforeEach(() => {
    mockSetSetting.mockClear();
    mockSettingRef.value = undefined;
  });

  it('should default to the Stream inbox when the setting is unset', () => {
    const tree = render();
    expect(has(tree, 'today-stream')).toBe(true);
    expect(has(tree, 'classic-today')).toBe(false);
  });

  it('should render the Cards deck when the setting is "cards"', () => {
    mockSettingRef.value = 'cards';
    const tree = render();
    expect(has(tree, 'classic-today')).toBe(true);
    expect(has(tree, 'today-stream')).toBe(false);
  });

  it('should treat any non-"cards" value as the Stream inbox', () => {
    mockSettingRef.value = 'stream';
    const tree = render();
    expect(has(tree, 'today-stream')).toBe(true);
    expect(has(tree, 'classic-today')).toBe(false);
  });

  it('should inject the view toggle into whichever view is active', () => {
    const cards = render();
    expect(has(cards, 'today-view-toggle')).toBe(true);

    mockSettingRef.value = 'stream';
    const stream = render();
    expect(has(stream, 'today-view-toggle')).toBe(true);
  });

  it('should persist a switch to Cards when the Cards segment is pressed', () => {
    const tree = render(); // default Stream
    pressByLabel(tree, 'Show Cards view');
    expect(mockSetSetting).toHaveBeenCalledWith(TODAY_VIEW_SETTING, 'cards');
  });

  it('should persist a switch back to Stream from the Cards view', () => {
    mockSettingRef.value = 'cards';
    const tree = render();
    pressByLabel(tree, 'Show Stream view');
    expect(mockSetSetting).toHaveBeenCalledWith(TODAY_VIEW_SETTING, 'stream');
  });

  it('should NOT persist when the already-active segment is pressed', () => {
    const tree = render(); // default Stream is active
    pressByLabel(tree, 'Show Stream view');
    expect(mockSetSetting).not.toHaveBeenCalled();
  });
});
