/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { hideContactWithUndo, mergePeopleWithUndo } from '@/data/repository';
import { useContactSelection } from './use-contact-selection';

jest.mock('@/data/repository', () => ({
  hideContactWithUndo: jest.fn(() => Promise.resolve({ personId: 'x', addedSuppressionKeys: [], wasHidden: false })),
  mergePeopleWithUndo: jest.fn(() =>
    Promise.resolve({
      survivorId: 'a',
      undo: { survivorId: 'a', peopleRows: [], touchpoints: [], addedSuppressionKeys: [] },
    }),
  ),
  undoHide: jest.fn(() => Promise.resolve()),
  undoMerge: jest.fn(() => Promise.resolve()),
}));

// Fixed hold so any deferred commit timer fires immediately when scheduled; the
// tests assert the synchronous pending state, not the eventual commit.
jest.mock('@/lib/pending-move', () => ({
  pendingHoldRemaining: () => 0,
}));

type Api = ReturnType<typeof useContactSelection>;

// Capture the latest hook value during render into a module probe so tests can
// drive the freshest handlers (each state update re-runs the host and refreshes
// this reference).
let latest!: Api;
let mutateCount = 0;
let undoCount = 0;

const Host = () => {
  const api = useContactSelection({
    onMutate: () => {
      mutateCount += 1;
    },
    onUndo: () => {
      undoCount += 1;
    },
  });
  // Mirror the freshest hook value into the module probe after each commit (never
  // during render) so tests drive the latest state + handlers.
  useEffect(() => {
    latest = api;
  });
  return null;
};

let renderer: ReactTestRenderer | null = null;
const mount = () => {
  act(() => {
    renderer = create(createElement(Host));
  });
};

const person = (id: string, name: string) => ({ id, name });

describe('useContactSelection', () => {
  beforeEach(() => {
    mutateCount = 0;
    undoCount = 0;
    (mergePeopleWithUndo as jest.Mock).mockClear();
    (hideContactWithUndo as jest.Mock).mockClear();
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
  });

  it('should enter selection mode and select the long-pressed id', () => {
    mount();

    act(() => {
      latest.enterSelection('a');
    });

    expect(latest.selectionMode).toBe(true);
    expect([...latest.selected]).toEqual(['a']);
  });

  it('should toggle an id in and out of the selection', () => {
    mount();

    act(() => {
      latest.enterSelection('a');
    });
    act(() => {
      latest.toggleSelect('a');
    });

    expect([...latest.selected]).toEqual([]);
  });

  it('should exit selection mode and clear the selection', () => {
    mount();

    act(() => {
      latest.enterSelection('a');
    });
    act(() => {
      latest.exitSelection();
    });

    expect(latest.selectionMode).toBe(false);
    expect([...latest.selected]).toEqual([]);
  });

  it('should not merge with fewer than two selected', async () => {
    mount();

    act(() => {
      latest.enterSelection('a');
    });
    await act(async () => {
      await latest.mergeSelected();
    });

    expect(mergePeopleWithUndo).not.toHaveBeenCalled();
  });

  it('should merge two selected contacts, offer an Undo snack, and drop the merged rows', async () => {
    mount();

    act(() => {
      latest.enterSelection('a');
    });
    act(() => {
      latest.toggleSelect('b');
    });
    await act(async () => {
      await latest.mergeSelected();
    });

    expect(mergePeopleWithUndo).toHaveBeenCalledWith(['a', 'b']);
    expect(latest.selectionMode).toBe(false);
    expect(latest.snack).toEqual({
      kind: 'merge',
      count: 2,
      undo: { survivorId: 'a', peopleRows: [], touchpoints: [], addedSuppressionKeys: [] },
    });
    // The survivor is restored; the absorbed 'b' stays optimistically removed.
    expect(latest.removedIds.has('b')).toBe(true);
    expect(latest.removedIds.has('a')).toBe(false);
  });

  it('should register a pending delete for each selected candidate and exit selection', () => {
    mount();

    act(() => {
      latest.enterSelection('a');
    });
    act(() => {
      latest.deleteSelected([person('a', 'Ada'), person('b', 'Alan')]);
    });

    expect(latest.selectionMode).toBe(false);
    expect(latest.pendingDeletes.has('a')).toBe(true);
    expect(latest.pendingDeletes.get('a')?.name).toBe('Ada');
    expect(latest.pendingDeletes.has('b')).toBe(false);
    expect(mutateCount).toBe(1);
  });

  it('should cancel a pending delete via Undo without hiding the contact', () => {
    mount();

    act(() => {
      latest.enterSelection('a');
    });
    act(() => {
      latest.deleteSelected([person('a', 'Ada')]);
    });
    act(() => {
      latest.cancelDelete('a');
    });

    expect(latest.pendingDeletes.has('a')).toBe(false);
    expect(undoCount).toBe(1);
  });

  it('should prune removed ids that are no longer present in the live list', async () => {
    mount();

    act(() => {
      latest.enterSelection('a');
    });
    act(() => {
      latest.toggleSelect('b');
    });
    await act(async () => {
      await latest.mergeSelected();
    });

    expect(latest.removedIds.has('b')).toBe(true);

    // 'b' has genuinely left the list — reconcile drops it from removedIds.
    act(() => {
      latest.reconcileRemovedIds(new Set(['a']));
    });

    expect(latest.removedIds.has('b')).toBe(false);
  });
});
