/// <reference types="jest" />
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import { CONVERSATION_STARTERS_CUSTOM_KEY } from '@/lib/custom-starters';

// The hook wires the setting-backed reactive read to persistence + the extension
// snapshot. Mock those seams so the test drives the read value and asserts the
// writes, without a real SQLite db or App Group container.
const mockUseSetting = jest.fn();
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: (...args: unknown[]) => mockUseSetting(...args),
}));

const mockSetSetting = jest.fn().mockResolvedValue(undefined);
jest.mock('@/data/repository', () => ({
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
}));

const mockBumpVersion = jest.fn();
jest.mock('@/data/store', () => ({
  bumpVersion: (...args: unknown[]) => mockBumpVersion(...args),
}));

const mockWriteImessageCustomStarters = jest.fn().mockResolvedValue(undefined);
jest.mock('@/lib/imessage-bridge', () => ({
  writeImessageCustomStarters: (...args: unknown[]) => mockWriteImessageCustomStarters(...args),
}));

import { type CustomStarters, useCustomStarters } from './use-custom-starters';

/**
 * Render the hook in a throwaway host and capture its latest return. Mirrors the
 * repo's `react-test-renderer` hook-test pattern (there is no `renderHook` here).
 */
function renderHook(): { current: CustomStarters } {
  const ref: { current: CustomStarters } = { current: null as unknown as CustomStarters };
  function Harness() {
    ref.current = useCustomStarters();
    return null;
  }
  act(() => {
    create(createElement(Harness));
  });
  return ref;
}

describe('useCustomStarters', () => {
  beforeEach(() => {
    mockUseSetting.mockReset().mockReturnValue(undefined);
    mockSetSetting.mockClear();
    mockBumpVersion.mockClear();
    mockWriteImessageCustomStarters.mockClear();
  });

  it('should expose an empty list when nothing is saved', () => {
    const hook = renderHook();
    const { items } = hook.current;

    expect(items).toEqual([]);
  });

  it('should parse the persisted setting value into a normalized list', () => {
    mockUseSetting.mockReturnValue(JSON.stringify(['  A ', 'A', 'B']));

    const hook = renderHook();
    const { items } = hook.current;

    expect(items).toEqual(['A', 'B']);
  });

  it('should persist, bump the store, and push to the extension when adding', async () => {
    mockUseSetting.mockReturnValue(JSON.stringify(['A']));

    const hook = renderHook();
    const { add } = hook.current;

    await act(async () => {
      add('  B  ');
    });

    expect(mockSetSetting).toHaveBeenCalledWith(
      CONVERSATION_STARTERS_CUSTOM_KEY,
      JSON.stringify(['A', 'B']),
    );
    expect(mockBumpVersion).toHaveBeenCalledTimes(1);
    expect(mockWriteImessageCustomStarters).toHaveBeenCalledWith(['A', 'B']);
  });

  it('should remove the entry at the given index', async () => {
    mockUseSetting.mockReturnValue(JSON.stringify(['A', 'B', 'C']));

    const hook = renderHook();
    const { remove } = hook.current;

    await act(async () => {
      remove(1);
    });

    expect(mockSetSetting).toHaveBeenCalledWith(
      CONVERSATION_STARTERS_CUSTOM_KEY,
      JSON.stringify(['A', 'C']),
    );
  });

  it('should replace the entry at the given index when updating', async () => {
    mockUseSetting.mockReturnValue(JSON.stringify(['A', 'B']));

    const hook = renderHook();
    const { update } = hook.current;

    await act(async () => {
      update(0, 'Z');
    });

    expect(mockSetSetting).toHaveBeenCalledWith(
      CONVERSATION_STARTERS_CUSTOM_KEY,
      JSON.stringify(['Z', 'B']),
    );
  });
});
