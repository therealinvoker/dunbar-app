/// <reference types="jest" />
import { Modal } from 'react-native';
import { createElement, useEffect } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { Button } from '@/components/Button';

import { useAddedLocation } from './use-added-location';

// Drive the device location APIs per test. `mock`-prefixed names are allowed
// inside a jest.mock factory.
const mockGetForeground = jest.fn();
const mockRequestForeground = jest.fn();
const mockGetCurrentPosition = jest.fn();
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: () => mockGetForeground(),
  requestForegroundPermissionsAsync: () => mockRequestForeground(),
  getCurrentPositionAsync: (opts: unknown) => mockGetCurrentPosition(opts),
  Accuracy: { Balanced: 3 },
}));

// Repository: capture the persisted decline + the row patch; feed the priming
// "already declined?" read. Also satisfies the theme's settings reads.
const mockGetSettingSync = jest.fn<string | undefined, [string]>();
const mockSetSetting = jest.fn();
const mockSaveAddedLocation = jest.fn();
jest.mock('@/data/repository', () => ({
  getSettingSync: (k: string) => mockGetSettingSync(k),
  setSetting: (k: string, v: string) => mockSetSetting(k, v),
  saveAddedLocation: (id: string, lat: number, lng: number) =>
    mockSaveAddedLocation(id, lat, lng),
}));

// Theme reaches through to SQLite (no native binding under Jest).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

type Capture = ReturnType<typeof useAddedLocation>['captureForNewContact'];

const box: { capture: Capture | null } = { capture: null };
const Host = () => {
  const { captureForNewContact, primingModal } = useAddedLocation();
  useEffect(() => {
    box.capture = captureForNewContact;
  }, [captureForNewContact]);
  return primingModal;
};

function mount(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(createElement(Host));
  });
  return tree;
}

/** Let fire-and-forget follow-ups (the GPS fix + row patch) settle. */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const modalVisible = (tree: TestRenderer.ReactTestRenderer): boolean =>
  tree.root.findByType(Modal).props.visible === true;

const button = (tree: TestRenderer.ReactTestRenderer, label: string) =>
  tree.root.findAllByType(Button).find((b) => b.props.label === label);

describe('useAddedLocation', () => {
  beforeEach(() => {
    box.capture = null;
    mockGetForeground.mockReset();
    mockRequestForeground.mockReset();
    mockGetCurrentPosition.mockReset();
    mockGetSettingSync.mockReset().mockReturnValue(undefined);
    mockSetSetting.mockReset();
    mockSaveAddedLocation.mockReset();
  });

  it('should capture without showing the modal when permission is already granted', async () => {
    mockGetForeground.mockResolvedValue({ status: 'granted', canAskAgain: true });
    mockGetCurrentPosition.mockResolvedValue({ coords: { latitude: 1.5, longitude: 2.5 } });

    const tree = mount();
    await act(async () => {
      await box.capture!('p-granted');
    });
    await flush();

    expect(modalVisible(tree)).toBe(false);
    expect(mockRequestForeground).not.toHaveBeenCalled();
    expect(mockSaveAddedLocation).toHaveBeenCalledWith('p-granted', 1.5, 2.5);
  });

  it('should show the priming modal (undetermined), then trigger the OS prompt only on "Allow"', async () => {
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
    mockRequestForeground.mockResolvedValue({ status: 'granted', canAskAgain: true });
    mockGetCurrentPosition.mockResolvedValue({ coords: { latitude: 10, longitude: 20 } });

    const tree = mount();
    let pending!: Promise<void>;
    act(() => {
      pending = box.capture!('p-allow');
    });
    // Let the permission read resolve so the soft-ask paints.
    await act(async () => {
      await Promise.resolve();
    });

    expect(modalVisible(tree)).toBe(true);
    // No OS prompt yet — the soft-ask comes strictly BEFORE it.
    expect(mockRequestForeground).not.toHaveBeenCalled();

    await act(async () => {
      button(tree, 'Allow location')?.props.onPress();
      await pending;
    });
    await flush();

    expect(mockRequestForeground).toHaveBeenCalledTimes(1);
    expect(mockSaveAddedLocation).toHaveBeenCalledWith('p-allow', 10, 20);
    expect(modalVisible(tree)).toBe(false);
  });

  it('should skip the OS prompt and persist the decline on "Not now" (contact still stands)', async () => {
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });

    const tree = mount();
    let pending!: Promise<void>;
    act(() => {
      pending = box.capture!('p-decline');
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(modalVisible(tree)).toBe(true);

    await act(async () => {
      button(tree, 'Not now')?.props.onPress();
      await pending; // resolves regardless → the add flow proceeds, contact stands
    });
    await flush();

    expect(mockRequestForeground).not.toHaveBeenCalled();
    expect(mockGetCurrentPosition).not.toHaveBeenCalled();
    expect(mockSaveAddedLocation).not.toHaveBeenCalled();
    // The first decline counted, which is already this flow's whole cap — it never primes again.
    expect(mockSetSetting).toHaveBeenCalledWith('location_priming_declined', '1');
  });

  it('should not re-prompt once the user has previously declined', async () => {
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
    mockGetSettingSync.mockReturnValue('1'); // one prior "Not now" — this flow's cap

    const tree = mount();
    await act(async () => {
      await box.capture!('p-again');
    });
    await flush();

    expect(modalVisible(tree)).toBe(false);
    expect(mockRequestForeground).not.toHaveBeenCalled();
    expect(mockSaveAddedLocation).not.toHaveBeenCalled();
  });

  // The add flow stops at ONE decline and must keep stopping as the shared count climbs past it
  // for the Where explainer's benefit. The reader this replaced tested `=== '1'`, so it would have
  // read every value here as "never declined" and started priming again mid-task.
  it.each([['2'], ['3'], ['9']])(
    'should stay retired at a decline count of %s, not just at exactly one',
    async (stored) => {
      mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
      mockGetSettingSync.mockReturnValue(stored);

      const tree = mount();
      await act(async () => {
        await box.capture!('p-counted');
      });
      await flush();

      expect(modalVisible(tree)).toBe(false);
      expect(mockRequestForeground).not.toHaveBeenCalled();
    },
  );

  // The recovery the Settings row exists for: resetting the count leaves the read at zero, and
  // because "Not now" returned before `requestForegroundPermissionsAsync` the OS prompt is still
  // unspent — so the soft-ask is offered again rather than skipped forever.
  //
  // Run over both cleared representations because they must stay interchangeable at every reader.
  // Settings writes '0' (keeping the row present so the merge's local-wins rule protects it);
  // `undefined` is the absent row a pre-seed install still has. `parseDeclineCount` scores both
  // zero — which is the whole licence for seeding the key, for writing '0' instead of deleting,
  // and for widening the flag to a count without a migration. If this ever forks, all three are
  // unsafe.
  it.each([
    ['0 — what Settings ▸ Privacy ▸ Location now writes', '0' as string | undefined],
    ['absent — a row never seeded, or deleted by an older build', undefined],
  ])('should prime again once the decline count reads as cleared (%s)', async (_label, cleared) => {
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
    mockGetSettingSync.mockReturnValue('1');

    const tree = mount();
    await act(async () => {
      await box.capture!('p-still-declined');
    });
    await flush();

    expect(modalVisible(tree)).toBe(false);

    mockGetSettingSync.mockReturnValue(cleared);
    act(() => {
      void box.capture!('p-after-clear');
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(modalVisible(tree)).toBe(true);
  });

  it('should never fire a dead OS prompt when permission is already denied', async () => {
    mockGetForeground.mockResolvedValue({ status: 'denied', canAskAgain: false });

    const tree = mount();
    await act(async () => {
      await box.capture!('p-denied');
    });
    await flush();

    expect(modalVisible(tree)).toBe(false);
    expect(mockRequestForeground).not.toHaveBeenCalled();
    expect(mockSaveAddedLocation).not.toHaveBeenCalled();
  });

  it('should not stamp a location when the user allows but the OS prompt is denied', async () => {
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
    mockRequestForeground.mockResolvedValue({ status: 'denied', canAskAgain: false });

    const tree = mount();
    let pending!: Promise<void>;
    act(() => {
      pending = box.capture!('p-os-denied');
    });
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      button(tree, 'Allow location')?.props.onPress();
      await pending;
    });
    await flush();

    expect(mockRequestForeground).toHaveBeenCalledTimes(1);
    expect(mockGetCurrentPosition).not.toHaveBeenCalled();
    expect(mockSaveAddedLocation).not.toHaveBeenCalled();
  });
});
