/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { Button } from '@/components/Button';
import { __resetSurfaceVisibilityForTest, __setAppActiveForTest } from '@/lib/surface-visibility';

import { useWhereLocationHint, type WhereLocationHintState } from './use-where-location-hint';

// Same shape as `use-location-setting.test.tsx`: drive the device permission APIs per test.
// `mock`-prefixed names are allowed inside a jest.mock factory.
const mockGetForeground = jest.fn();
const mockRequestForeground = jest.fn();
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: () => mockGetForeground(),
  requestForegroundPermissionsAsync: () => mockRequestForeground(),
}));

// The stored decline count the cap is read against, plus the increment a refusal writes.
const mockGetSettingSync = jest.fn<string | undefined, [string]>();
const mockSetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  getSettingSync: (k: string) => mockGetSettingSync(k),
  setSetting: (k: string, v: string) => mockSetSetting(k, v),
}));

// The soft-ask reaches through to SQLite for its themed styles (no native binding under Jest).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const box: { hint: WhereLocationHintState | null } = { hint: null };
const Host = () => {
  const hint = useWhereLocationHint();
  useEffect(() => {
    box.hint = hint;
  });
  return hint.primingModal;
};

async function mount(): Promise<TestRenderer.ReactTestRenderer> {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(createElement(Host));
  });
  return tree;
}

/** Let the permission read / request promises settle back into state. */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const press = (tree: TestRenderer.ReactTestRenderer, label: string) =>
  tree.root.findAllByType(Button).find((b) => b.props.label === label)?.props.onPress();

describe('useWhereLocationHint', () => {
  beforeEach(() => {
    box.hint = null;
    __resetSurfaceVisibilityForTest();
    mockGetForeground.mockReset();
    mockRequestForeground.mockReset();
    mockGetSettingSync.mockReset().mockReturnValue(undefined);
    mockSetSetting.mockReset().mockResolvedValue(undefined);
  });

  it('should stay silent rather than guess when the module cannot answer', async () => {
    mockGetForeground.mockRejectedValue(new Error('no location module'));

    await mount();
    await flush();

    expect(box.hint?.hint).toBe('none');
  });

  it('should re-read on return, so a grant made in iOS Settings is not shown stale', async () => {
    // The `settings` branch deep-links out of the app, which is exactly when the user can
    // change the permission behind our back — the same hazard `useLocationSetting` guards.
    mockGetForeground.mockResolvedValue({ status: 'denied', canAskAgain: false });

    await mount();
    expect(box.hint?.hint).toBe('settings');

    mockGetForeground.mockResolvedValue({ status: 'granted', canAskAgain: true });
    await act(async () => {
      __setAppActiveForTest(false);
    });
    await act(async () => {
      __setAppActiveForTest(true);
    });
    await flush();

    expect(box.hint?.hint).toBe('none');
  });

  it('should not re-read while the app is backgrounded', async () => {
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });

    await mount();
    const readsWhileVisible = mockGetForeground.mock.calls.length;
    await act(async () => {
      __setAppActiveForTest(false);
    });
    await flush();

    expect(mockGetForeground).toHaveBeenCalledTimes(readsWhileVisible);
  });

  it('should retire itself on the decline that reaches the cap, without a tab switch', async () => {
    // The persisted count is what survives the session, but the hint is on screen NOW and
    // must not invite a fourth refusal before the next return to this surface re-reads.
    mockGetSettingSync.mockReturnValue('2');
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });

    const tree = await mount();
    expect(box.hint?.hint).toBe('prime');

    await act(async () => {
      box.hint?.activate();
    });
    await act(async () => {
      press(tree, 'Not now');
    });
    await flush();

    expect(mockSetSetting).toHaveBeenCalledWith('location_priming_declined', '3');
    expect(box.hint?.hint).toBe('none');
  });

  it('should reflect the OS answer once the soft-ask is accepted', async () => {
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
    mockRequestForeground.mockResolvedValue({ status: 'denied', canAskAgain: false });

    const tree = await mount();
    await act(async () => {
      box.hint?.activate();
    });
    await act(async () => {
      press(tree, 'Allow location');
    });
    await flush();

    // Refusing the system dialog is the one route into `blocked`, and the card has to say
    // so straight away rather than keep offering a prompt the OS will now suppress.
    expect(box.hint?.hint).toBe('settings');
    expect(mockSetSetting).not.toHaveBeenCalled();
  });
});
