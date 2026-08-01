/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { PersonSharedCircles } from './PersonSharedCircles';
import type { PersonSharedCircleLink } from '@/hooks/use-person-shared-circles';

// The theme hooks reach through to the SQLite-backed db (no native binding under
// Jest); stub it to the no-db path. The hook itself is mocked below, so this is
// only for the transitive import chain (use-theme → circles → db).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Drive the section purely off the hook: the hook has its own test, so here we
// control its `links`/`toggle` to prove the chip rendering + tap wiring.
const mockToggle = jest.fn();
const holder: { links: PersonSharedCircleLink[] } = { links: [] };
jest.mock('@/hooks/use-person-shared-circles', () => ({
  usePersonSharedCircles: () => ({ links: holder.links, toggle: mockToggle, ready: true }),
}));

function render() {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<PersonSharedCircles personId="p1" personName="Jane" />);
  });
  return tree;
}

const chip = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find((n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function');

beforeEach(() => {
  mockToggle.mockReset();
  holder.links = [
    { sharedCircleId: 'sc-a', name: 'Family', isMember: true },
    { sharedCircleId: 'sc-b', name: 'Work', isMember: false },
  ];
});

describe('PersonSharedCircles', () => {
  it('should render a chip per shared circle', () => {
    const tree = render();

    const flat = JSON.stringify(tree.toJSON());

    expect(flat).toContain('Family');
    expect(flat).toContain('Work');
  });

  it('should render nothing when the device belongs to no shared circles', () => {
    holder.links = [];

    const tree = render();

    expect(tree.toJSON()).toBeNull();
  });

  it('should link the person to a circle they are not yet in', () => {
    const tree = render();

    act(() => {
      chip(tree, 'Tap to share Jane with Work.').props.onPress();
    });

    expect(mockToggle).toHaveBeenCalledWith('sc-b', true);
  });

  it('should unlink the person from a circle they are already in', () => {
    const tree = render();

    act(() => {
      chip(tree, 'Sharing Jane with Family. Tap to stop.').props.onPress();
    });

    expect(mockToggle).toHaveBeenCalledWith('sc-a', false);
  });

  it('should expose accessible toggle state on each chip (a11y)', () => {
    const tree = render();

    const on = chip(tree, 'Sharing Jane with Family. Tap to stop.');
    const off = chip(tree, 'Tap to share Jane with Work.');

    expect(on.props.accessibilityRole).toBe('button');
    expect(on.props.accessibilityState).toEqual({ selected: true });
    expect(off.props.accessibilityState).toEqual({ selected: false });
  });
});
