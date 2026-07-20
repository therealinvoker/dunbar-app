/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import type { Person } from '@/data/types';

import { TodayDiagnostics, type FeedDiagnostics } from './TodayDiagnostics';

// Theme reaches through the repository to the SQLite-backed db, absent under
// Jest. Stub it to the no-db path so the panel renders in isolation.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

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

describe('TodayDiagnostics', () => {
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
});
