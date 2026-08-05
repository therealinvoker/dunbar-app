import { loadUserContactIdSync } from '@/hooks/use-linked-contact';
import { loadNameOrderSync } from '@/hooks/use-name-order';
import { loadSelfPersonIdSync } from '@/hooks/use-self-person';
import { loadCircleThemeSync, loadThemePrefSync } from '@/hooks/use-theme';
import { loadUserDisplayNameSync } from '@/hooks/use-user-display-name';
import { loadUserProfileSync } from '@/hooks/use-user-profile';

import { refreshCachesAfterSync } from './post-sync-refresh';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));
jest.mock('@/hooks/use-linked-contact', () => ({ loadUserContactIdSync: jest.fn() }));
jest.mock('@/hooks/use-name-order', () => ({ loadNameOrderSync: jest.fn() }));
jest.mock('@/hooks/use-self-person', () => ({ loadSelfPersonIdSync: jest.fn() }));
jest.mock('@/hooks/use-theme', () => ({ loadThemePrefSync: jest.fn(), loadCircleThemeSync: jest.fn() }));
jest.mock('@/hooks/use-user-display-name', () => ({ loadUserDisplayNameSync: jest.fn() }));
jest.mock('@/hooks/use-user-profile', () => ({ loadUserProfileSync: jest.fn() }));

/** Every settings-backed store a merged snapshot can invalidate. */
const LOADERS = [
  ['theme preference', loadThemePrefSync],
  ['circle theme', loadCircleThemeSync],
  ['name order', loadNameOrderSync],
  ['user display name', loadUserDisplayNameSync],
  ['linked contact id', loadUserContactIdSync],
  ['user profile', loadUserProfileSync],
  ['self person id', loadSelfPersonIdSync],
] as const;

describe('refreshCachesAfterSync', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each(LOADERS.map(([label, fn]) => [label, fn] as const))(
    'should re-read the %s store from the merged database',
    (_label, loader) => {
      // These stores cache their setting in a module-level `let` behind their OWN listener set, so a
      // sync that writes `settings` straight to SQLite leaves them serving pre-sync values until the
      // app is relaunched — the same class of bug as the stale circle registry.
      refreshCachesAfterSync();

      expect(loader).toHaveBeenCalledTimes(1);
    },
  );

  it('should keep refreshing the remaining stores when one loader throws', () => {
    // The transaction has already committed by this point; a refresh hiccup must never fail the sync
    // or strand the stores after it in the list.
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    (loadThemePrefSync as jest.Mock).mockImplementation(() => {
      throw new Error('settings read failed');
    });

    refreshCachesAfterSync();

    expect(loadSelfPersonIdSync).toHaveBeenCalledTimes(1);
  });

  it('should not throw when a loader fails', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    (loadUserProfileSync as jest.Mock).mockImplementation(() => {
      throw new Error('settings read failed');
    });

    const run = () => refreshCachesAfterSync();

    expect(run).not.toThrow();
  });
});
