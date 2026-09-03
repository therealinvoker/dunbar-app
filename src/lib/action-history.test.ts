import {
  actionKindLabel,
  actionSubtitle,
  isActionUndoable,
  type ActionHistoryEvent,
} from './action-history';

const DAY = 24 * 60 * 60 * 1000;

function ev(overrides: Partial<ActionHistoryEvent> = {}): ActionHistoryEvent {
  return {
    id: 'ae_1',
    kind: 'merge',
    createdAt: 0,
    summary: 'Merged A into B',
    undoneAt: null,
    ...overrides,
  };
}

describe('actionKindLabel', () => {
  it('labels the three known kinds', () => {
    expect(actionKindLabel('merge')).toBe('Merge');
    expect(actionKindLabel('delete')).toBe('Removed');
    expect(actionKindLabel('move')).toBe('Move');
  });

  it('falls back to a neutral word for an unknown/legacy kind', () => {
    expect(actionKindLabel('frobnicate')).toBe('Action');
  });
});

describe('isActionUndoable', () => {
  it('is undoable while undoneAt is null', () => {
    expect(isActionUndoable(ev({ undoneAt: null }))).toBe(true);
  });

  it('is no longer undoable once undoneAt is stamped', () => {
    expect(isActionUndoable(ev({ undoneAt: 123 }))).toBe(false);
  });
});

describe('actionSubtitle', () => {
  it('shows how long ago an un-undone action happened', () => {
    const now = 3 * DAY;
    expect(actionSubtitle(ev({ createdAt: 0, undoneAt: null }), now)).toBe('3d ago');
  });

  it('reports when it was undone once reversed, not when it happened', () => {
    const now = 5 * DAY;
    // Happened 5d ago but undone 1d ago → the sub-line names the undo.
    expect(actionSubtitle(ev({ createdAt: 0, undoneAt: 4 * DAY }), now)).toBe('Undone yesterday');
  });
});
