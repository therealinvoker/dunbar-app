/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { RhythmPicker } from './RhythmPicker';

// The theme hooks reach through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Spy on the write the picker performs without touching a real database.
const mockSetCadence = jest.fn();
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  setCadenceDaysForCircle: (...args: unknown[]) => mockSetCadence(...args),
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<SafeAreaProvider initialMetrics={metrics}>{element}</SafeAreaProvider>);
  });
  return tree;
}

function pressByLabel(tree: TestRenderer.ReactTestRenderer, label: string): void {
  const node = tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  )[0];
  act(() => {
    node!.props.onPress();
  });
}

describe('RhythmPicker', () => {
  beforeEach(() => {
    mockSetCadence.mockClear();
  });

  it('should show the circle name in the heading', () => {
    const tree = render(
      <RhythmPicker visible circleKey="inner" label="Inner" currentDays={30} onClose={jest.fn()} />,
    );

    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Rhythm · Inner');
  });

  it('should write the chosen preset and close', () => {
    const onClose = jest.fn();
    const tree = render(
      <RhythmPicker visible circleKey="inner" label="Inner" currentDays={30} onClose={onClose} />,
    );

    pressByLabel(tree, 'Every 7 days');

    expect(mockSetCadence).toHaveBeenCalledWith('inner', 7);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('should write Never (0 days) when Never is chosen', () => {
    const onClose = jest.fn();
    const tree = render(
      <RhythmPicker visible circleKey="close" label="Close" currentDays={30} onClose={onClose} />,
    );

    pressByLabel(tree, 'Never');

    expect(mockSetCadence).toHaveBeenCalledWith('close', 0);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
