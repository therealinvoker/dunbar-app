/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import MetaHelper from './meta-helper';

// The theme hook reaches the SQLite-backed db at load time; stub it to the
// no-db path so the screen renders in isolation. Hoisted above imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockBack = jest.fn();
let mockTarget: string | undefined = 'instagram';
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ target: mockTarget }),
  useRouter: () => ({ back: mockBack, push: jest.fn() }),
}));

const mockStartMetaImport = jest.fn();
jest.mock('@/lib/meta-import', () => ({
  startMetaImport: (...args: unknown[]) => mockStartMetaImport(...args),
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>{element}</SafeAreaProvider>,
    );
  });
  return tree;
}

/** Concatenate the visible text under a test instance. */
function textOf(instance: TestRenderer.ReactTestInstance): string {
  return instance.children
    .map((child) => (typeof child === 'string' ? child : textOf(child)))
    .join('');
}

/** Find the accessible button whose label text matches. */
function findButton(tree: TestRenderer.ReactTestRenderer, label: string) {
  return tree.root
    .findAll((node) => node.props.accessibilityRole === 'button')
    .find((button) => textOf(button).includes(label))!;
}

describe('MetaHelper', () => {
  beforeEach(() => {
    mockBack.mockClear();
    mockStartMetaImport.mockClear();
    mockTarget = 'instagram';
  });

  it('should render the Instagram export instructions and the honesty note', () => {
    const tree = render(<MetaHelper />);
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Instagram');
    expect(json).toContain('Download your information');
    expect(json).toContain('nothing is uploaded');
  });

  it('should tell the user to pick JSON format and the All time date range', () => {
    const tree = render(<MetaHelper />);
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('JSON');
    expect(json).toContain('All time');
  });

  it('should render the Facebook variant with Messenger and Friends when target is facebook', () => {
    mockTarget = 'facebook';

    const tree = render(<MetaHelper />);
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Facebook');
    expect(json).toContain('Messenger');
    expect(json).toContain('Friends');
  });

  it('should expose the picker action as an accessible button', () => {
    const tree = render(<MetaHelper />);

    const button = findButton(tree, 'Choose your file');

    expect(button.props.accessibilityRole).toBe('button');
    expect(button.props.accessibilityState).toEqual({ disabled: false });
  });

  it('should expose an accessible Close affordance that dismisses the sheet', () => {
    const tree = render(<MetaHelper />);

    const close = tree.root.find(
      (node) =>
        node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Close',
    );
    act(() => {
      close.props.onPress();
    });

    expect(close.props.accessibilityLabel).toBe('Close');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('should start the import for the current target and navigate back when the file button is pressed', () => {
    const tree = render(<MetaHelper />);
    const button = findButton(tree, 'Choose your file');

    act(() => {
      button.props.onPress();
    });

    expect(mockStartMetaImport).toHaveBeenCalledWith('instagram');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});
