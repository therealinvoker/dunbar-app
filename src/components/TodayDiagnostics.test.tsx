/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

import { TodayDiagnostics, type FeedDiagnostics } from './TodayDiagnostics';

// Theme reaches through the repository to the SQLite-backed db, absent under
// Jest. Stub it to the no-db path so the panel renders in isolation.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Capture the clipboard write so the Copy button test can assert the copied text.
const mockSetStringAsync = jest.fn((_text: string) => Promise.resolve(true));
jest.mock('expo-clipboard', () => ({
  setStringAsync: (text: string) => mockSetStringAsync(text),
}));

// The panel reads the running-bundle identity from expo-updates; provide stable
// values so the render is deterministic and the "n/a" fallback isn't exercised.
jest.mock('expo-updates', () => ({
  updateId: 'update-abc-123',
  createdAt: new Date('2026-07-20T10:00:00Z'),
  channel: 'production',
  runtimeVersion: '1.2.0',
  isEmbeddedLaunch: false,
}));

const feed: FeedDiagnostics = {
  feedOrderLength: 0,
  liveFeedOrderLength: 0,
  feedEligibleCount: 0,
  dailyExcludeCount: 0,
  actionedCount: 0,
  baselineReachedCount: 0,
  dailyNudgesCount: 0,
};

const people: Person[] = [
  {
    id: 'p1',
    name: 'Jane',
    initials: 'J',
    circle: 'network',
    cadence: 'Yearly',
    channelLabel: 'usually texts',
    lastContactDays: 0,
    lastContactAt: Date.now(),
    hasRealContact: true,
    rhythmProgress: 0,
    intervalDays: 0,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
  },
];

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

const buttonByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

describe('TodayDiagnostics', () => {
  beforeEach(() => {
    mockSetStringAsync.mockClear();
  });

  it('should render the debug heading, OTA identity, pipeline and feed counts', () => {
    const tree = render(<TodayDiagnostics allPeople={people} feed={feed} />);

    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('🔧 DEBUG');
    expect(json).toContain('update-abc-123');
    expect(json).toContain('runtimeVersion');
    expect(json).toContain('total loaded');
    expect(json).toContain('feedEligibleIds');
  });

  it('should omit the feed-computation sections when no feed is provided (Settings variant)', () => {
    const tree = render(<TodayDiagnostics allPeople={people} scroll={false} />);

    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('🔧 DEBUG');
    expect(json).toContain('update-abc-123');
    expect(json).toContain('total loaded');
    expect(json).not.toContain('feedEligibleIds');
    expect(json).not.toContain('daily nudges');
  });

  it('should expose an accessible Copy button', () => {
    const tree = render(<TodayDiagnostics allPeople={people} feed={feed} />);

    const copy = buttonByLabel(tree, 'Copy debug info');

    expect(copy.props.accessibilityRole).toBe('button');
  });

  it('should copy the full readout as label:value text when Copy is pressed', async () => {
    const tree = render(<TodayDiagnostics allPeople={people} feed={feed} />);

    await act(async () => {
      buttonByLabel(tree, 'Copy debug info').props.onPress();
    });

    const copiedText = mockSetStringAsync.mock.calls[0]?.[0] ?? '';

    expect(copiedText).toContain('updateId: update-abc-123');
    expect(copiedText).toContain('runtimeVersion: 1.2.0');
    expect(copiedText).toContain('total loaded: 1');
    expect(copiedText).toContain('feedEligibleIds: 0');
    expect(copiedText).toContain('daily nudges: 0');
  });

  it('should include the per-circle rhythm breakdown in the copied text', async () => {
    const tree = render(<TodayDiagnostics allPeople={people} feed={feed} />);

    await act(async () => {
      buttonByLabel(tree, 'Copy debug info').props.onPress();
    });

    const copiedText = mockSetStringAsync.mock.calls[0]?.[0] ?? '';

    expect(copiedText).toContain('— Per-circle rhythm —');
    expect(copiedText).toContain('network: n=1 real=1 ph=0');
    expect(copiedText).toContain('dueSel=0 duePh=0 appr=0');
  });

  it('should omit feed lines from the copied text when no feed is provided', async () => {
    const tree = render(<TodayDiagnostics allPeople={people} scroll={false} />);

    await act(async () => {
      buttonByLabel(tree, 'Copy debug info').props.onPress();
    });

    const copiedText = mockSetStringAsync.mock.calls[0]?.[0] ?? '';

    expect(copiedText).toContain('total loaded: 1');
    expect(copiedText).not.toContain('feedEligibleIds');
  });
});
