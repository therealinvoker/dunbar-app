/// <reference types="jest" />
import { getDisplayVersion } from './app-version';

// The desktop-shell check gates whether we prefer the injected desktop version; drive it per test.
let mockIsDesktop = false;
jest.mock('@/lib/desktop-shell', () => ({
  isDesktopShell: () => mockIsDesktop,
}));

// Constants.expoConfig.version is the native / standalone-web source; drive it per test.
let mockExpoVersion: string | undefined = '1.4.2';
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    get expoConfig() {
      return { version: mockExpoVersion };
    },
  },
}));

type VersionWindow = { __dunbarAppVersion?: unknown };
const w = globalThis as unknown as VersionWindow;

beforeEach(() => {
  mockIsDesktop = false;
  mockExpoVersion = '1.4.2';
  delete w.__dunbarAppVersion;
});

describe('getDisplayVersion', () => {
  it('should return the injected desktop version on the desktop shell', () => {
    mockIsDesktop = true;
    mockExpoVersion = '1.3.1'; // the stale embedded manifest value — must be ignored on desktop
    w.__dunbarAppVersion = '1.4.2';

    const version = getDisplayVersion();

    expect(version).toBe('1.4.2');
  });

  it('should return the Constants version on native / standalone web', () => {
    mockIsDesktop = false;
    mockExpoVersion = '1.4.2';
    w.__dunbarAppVersion = '9.9.9'; // present but must be ignored off-desktop

    const version = getDisplayVersion();

    expect(version).toBe('1.4.2');
  });

  it('should fall back to the Constants version on desktop when nothing is injected', () => {
    mockIsDesktop = true;
    mockExpoVersion = '1.4.2';

    const version = getDisplayVersion();

    expect(version).toBe('1.4.2');
  });

  it('should fall back to the Constants version on desktop when the injected value is blank', () => {
    mockIsDesktop = true;
    mockExpoVersion = '1.4.2';
    w.__dunbarAppVersion = '';

    const version = getDisplayVersion();

    expect(version).toBe('1.4.2');
  });

  it('should fall back to "1.0" when neither the bridge nor Constants has a version', () => {
    mockIsDesktop = false;
    mockExpoVersion = undefined;

    const version = getDisplayVersion();

    expect(version).toBe('1.0');
  });
});
