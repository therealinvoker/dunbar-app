/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { setCircleQuiet } from '@/data/repository';
import { bumpVersionSoon } from '@/data/store';

import {
  PENDING_MOVE_FADE_MS,
  PENDING_MOVE_HOLD_MS,
  UNDO_SPINNER_MS,
  usePendingCircleMoves,
} from './use-pending-circle-moves';

jest.mock('@/data/repository', () => ({
  setCircleQuiet: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/data/store', () => ({
  bumpVersionSoon: jest.fn(),
}));

const mockedSetCircleQuiet = setCircleQuiet as jest.MockedFunction<typeof setCircleQuiet>;
const mockedBump = bumpVersionSoon as jest.MockedFunction<typeof bumpVersionSoon>;

type Api = ReturnType<typeof usePendingCircleMoves>;

let latest!: Api;

const Host = () => {
  const api = usePendingCircleMoves();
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

describe('usePendingCircleMoves', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockedSetCircleQuiet.mockClear();
    mockedBump.mockClear();
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('should register a pending strip and write the destination circle on commit', () => {
    mount();

    act(() => {
      latest.commitMove({ id: 'p1', from: 'friends', to: 'acquaintances', name: 'Jane' });
    });

    const move = latest.pendingMoves.get('p1');

    expect(move).toMatchObject({ id: 'p1', from: 'friends', to: 'acquaintances', name: 'Jane' });
    expect(mockedSetCircleQuiet).toHaveBeenCalledWith('p1', 'acquaintances');
    expect(mockedBump).toHaveBeenCalledTimes(1);
  });

  it('should dissolve the strip after the hold + fade window elapses', () => {
    mount();

    act(() => {
      latest.commitMove({ id: 'p1', from: 'friends', to: 'acquaintances', name: 'Jane' });
    });

    act(() => {
      jest.advanceTimersByTime(PENDING_MOVE_HOLD_MS + PENDING_MOVE_FADE_MS + 1);
    });

    const move = latest.pendingMoves.get('p1');

    expect(move).toBeUndefined();
  });

  it('should reverse the move on Undo, writing the original circle back', () => {
    mount();

    act(() => {
      latest.commitMove({ id: 'p1', from: 'friends', to: 'acquaintances', name: 'Jane' });
    });
    mockedSetCircleQuiet.mockClear();

    act(() => {
      latest.undoMove('p1');
    });

    const undoingDuringRevert = latest.undoingIds.has('p1');

    expect(undoingDuringRevert).toBe(true);
    expect(mockedSetCircleQuiet).toHaveBeenCalledWith('p1', 'friends');

    act(() => {
      jest.advanceTimersByTime(UNDO_SPINNER_MS + 1);
    });

    const stillUndoing = latest.undoingIds.has('p1');
    const move = latest.pendingMoves.get('p1');

    expect(stillUndoing).toBe(false);
    expect(move).toBeUndefined();
  });

  it('should no-op Undo for an unknown id', () => {
    mount();

    act(() => {
      latest.undoMove('nope');
    });

    expect(mockedSetCircleQuiet).not.toHaveBeenCalled();
  });
});
