/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { Linking } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { __resetSurfaceVisibilityForTest, __setAppActiveForTest } from '@/lib/surface-visibility';

import { type LocationSetting, useLocationSetting } from './use-location-setting';

// Same shape as `use-added-location.test.tsx`: drive the device permission APIs per test.
// `mock`-prefixed names are allowed inside a jest.mock factory.
const mockGetForeground = jest.fn();
const mockRequestForeground = jest.fn();
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: () => mockGetForeground(),
  requestForegroundPermissionsAsync: () => mockRequestForeground(),
}));

// The only repository call the row makes: clearing the soft-ask decline. It writes '0' rather than
// deleting, so the row stays PRESENT and the merge's local-wins rule keeps protecting it — see the
// comment on the write itself.
const mockSetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  setSetting: (k: string, v: string) => mockSetSetting(k, v),
}));

const box: { setting: LocationSetting | null } = { setting: null };
const Host = () => {
  const setting = useLocationSetting();
  useEffect(() => {
    box.setting = setting;
  });
  return null;
};

async function mount(): Promise<void> {
  await act(async () => {
    TestRenderer.create(createElement(Host));
  });
}

/** Let the permission read / request promises settle back into state. */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

let openSettings: jest.SpyInstance;

describe('useLocationSetting', () => {
  beforeEach(() => {
    box.setting = null;
    __resetSurfaceVisibilityForTest();
    mockGetForeground.mockReset();
    mockRequestForeground.mockReset();
    mockSetSetting.mockReset().mockResolvedValue(undefined);
    openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  });

  afterEach(() => {
    openSettings.mockRestore();
  });

  describe('the three-way branch', () => {
    it('should read as granted when the OS has already granted', async () => {
      mockGetForeground.mockResolvedValue({ status: 'granted', canAskAgain: true });

      await mount();

      expect(box.setting?.state).toBe('granted');
    });

    it('should read as askable when undetermined — the decline never spent the prompt', async () => {
      mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });

      await mount();

      expect(box.setting?.state).toBe('ask');
    });

    it('should read as blocked once the OS prompt is spent', async () => {
      mockGetForeground.mockResolvedValue({ status: 'denied', canAskAgain: false });

      await mount();

      expect(box.setting?.state).toBe('blocked');
    });

    it('should never spend the OS prompt just to render the row', async () => {
      mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });

      await mount();

      // `getForegroundPermissionsAsync` reads; `requestForegroundPermissionsAsync` spends.
      expect(mockGetForeground).toHaveBeenCalled();
      expect(mockRequestForeground).not.toHaveBeenCalled();
    });

    it('should stay hidden rather than guess when the module cannot answer', async () => {
      mockGetForeground.mockRejectedValue(new Error('no location module'));

      await mount();
      await flush();

      expect(box.setting?.state).toBeNull();
    });
  });

  describe('turning it on from the askable state', () => {
    it('should clear the decline AND fire the real prompt immediately', async () => {
      mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
      mockRequestForeground.mockResolvedValue({ status: 'granted', canAskAgain: true });

      await mount();
      await act(async () => {
        box.setting?.activate();
      });
      await flush();

      // Both halves matter: clearing alone would make the user go add a contact to find out
      // whether it worked, and asking alone would leave the add flow still suppressed.
      expect(mockSetSetting).toHaveBeenCalledWith('location_priming_declined', '0');
      expect(mockRequestForeground).toHaveBeenCalledTimes(1);
      // And in that order: a dialog dismissed without a decision must still leave the
      // add flow free to prime again, which only holds if the clear already landed.
      expect(mockSetSetting.mock.invocationCallOrder[0]).toBeLessThan(
        mockRequestForeground.mock.invocationCallOrder[0],
      );
      // The prompt is the whole point here — this state must NOT deep-link.
      expect(openSettings).not.toHaveBeenCalled();
    });

    it('should reflect a granted result without waiting for a re-read', async () => {
      mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
      mockRequestForeground.mockResolvedValue({ status: 'granted', canAskAgain: true });

      await mount();
      await act(async () => {
        box.setting?.activate();
      });
      await flush();

      expect(box.setting?.state).toBe('granted');
    });

    it('should reflect a denied result, which is now the only spent-prompt route', async () => {
      mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
      mockRequestForeground.mockResolvedValue({ status: 'denied', canAskAgain: false });

      await mount();
      await act(async () => {
        box.setting?.activate();
      });
      await flush();

      expect(box.setting?.state).toBe('blocked');
    });

    it('should still clear the decline when the user dismisses the prompt undecided', async () => {
      mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
      mockRequestForeground.mockRejectedValue(new Error('dismissed'));

      await mount();
      await act(async () => {
        box.setting?.activate();
      });
      await flush();

      // The flag is cleared first on purpose, so the add flow primes again either way.
      expect(mockSetSetting).toHaveBeenCalledWith('location_priming_declined', '0');
      expect(box.setting?.state).toBe('ask');
    });
  });

  describe('the two states Dunbar cannot change on its own', () => {
    it('should deep-link to iOS Settings to revoke a granted permission', async () => {
      mockGetForeground.mockResolvedValue({ status: 'granted', canAskAgain: true });

      await mount();
      await act(async () => {
        box.setting?.activate();
      });
      await flush();

      expect(openSettings).toHaveBeenCalledTimes(1);
      // No second local "capture enabled" flag that could disagree with the OS.
      expect(mockSetSetting).not.toHaveBeenCalled();
      expect(mockRequestForeground).not.toHaveBeenCalled();
    });

    it('should deep-link to iOS Settings rather than fire a dead prompt when blocked', async () => {
      mockGetForeground.mockResolvedValue({ status: 'denied', canAskAgain: false });

      await mount();
      await act(async () => {
        box.setting?.activate();
      });
      await flush();

      expect(openSettings).toHaveBeenCalledTimes(1);
      expect(mockRequestForeground).not.toHaveBeenCalled();
    });
  });

  it('should re-read on return, so a change made in iOS Settings is not shown stale', async () => {
    mockGetForeground.mockResolvedValue({ status: 'denied', canAskAgain: false });

    await mount();
    expect(box.setting?.state).toBe('blocked');

    // The user leaves for iOS Settings, grants there, and comes back.
    mockGetForeground.mockResolvedValue({ status: 'granted', canAskAgain: true });
    await act(async () => {
      __setAppActiveForTest(false);
    });
    await act(async () => {
      __setAppActiveForTest(true);
    });
    await flush();

    expect(box.setting?.state).toBe('granted');
  });

  it('should not re-read while the app is backgrounded', async () => {
    mockGetForeground.mockResolvedValue({ status: 'granted', canAskAgain: true });

    await mount();
    const readsWhileVisible = mockGetForeground.mock.calls.length;
    await act(async () => {
      __setAppActiveForTest(false);
    });
    await flush();

    expect(mockGetForeground).toHaveBeenCalledTimes(readsWhileVisible);
  });
});
