/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import Index from './index';

// Capture Redirect targets without a real router.
const mockRedirect = jest.fn();
jest.mock('expo-router', () => ({
  Redirect: ({ href }: { href: string }) => {
    mockRedirect(href);
    return null;
  },
}));

// Drive the persisted onboarding flag per test.
let mockOnboardingComplete: string | undefined;
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: () => mockOnboardingComplete,
}));

// The DB is present in these routing tests (the loading guard only matters when the
// flag is still undefined, which these cases don't exercise).
jest.mock('@/data/db', () => ({ hasDatabase: true }));

// Capture the durable onboarding-complete write (the desktop fix).
const mockSetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
}));

// The desktop shell runs the web bundle; the mobile explainers (welcome → tips →
// connect) are a phone-only first-run flow. On desktop (Platform.OS === 'web') the
// app must land on Circles as a completed user and persist the same
// `onboarding_complete` flag so the Electron post-import reload never bounces back
// into the explainers. Native mobile keeps its first-run explainers.
describe('Index route (first-run vs returning gate)', () => {
  const ORIGINAL_OS = Platform.OS;

  beforeEach(() => {
    mockRedirect.mockClear();
    mockSetSetting.mockClear();
    mockOnboardingComplete = undefined;
  });

  afterEach(() => {
    Platform.OS = ORIGINAL_OS;
  });

  const render = () => {
    act(() => {
      TestRenderer.create(<Index />);
    });
  };

  it('should send a native first-run user to the onboarding explainers', () => {
    Platform.OS = 'ios';
    mockOnboardingComplete = '0';

    render();

    expect(mockRedirect).toHaveBeenCalledWith('/onboarding/welcome');
    expect(mockSetSetting).not.toHaveBeenCalled();
  });

  it('should send a native returning user straight to Circles', () => {
    Platform.OS = 'ios';
    mockOnboardingComplete = '1';

    render();

    expect(mockRedirect).toHaveBeenCalledWith('/(tabs)/circles');
  });

  it('should send a desktop (web) first-run user straight to Circles, skipping the explainers', () => {
    Platform.OS = 'web';
    mockOnboardingComplete = '0';

    render();

    expect(mockRedirect).toHaveBeenCalledWith('/(tabs)/circles');
    expect(mockRedirect).not.toHaveBeenCalledWith('/onboarding/welcome');
  });

  it('should mark onboarding complete on desktop so the returning-user state survives the reload', () => {
    Platform.OS = 'web';
    mockOnboardingComplete = '0';

    render();

    expect(mockSetSetting).toHaveBeenCalledWith('onboarding_complete', '1');
  });

  it('should not rewrite the desktop onboarding flag when it is already complete', () => {
    Platform.OS = 'web';
    mockOnboardingComplete = '1';

    render();

    expect(mockRedirect).toHaveBeenCalledWith('/(tabs)/circles');
    expect(mockSetSetting).not.toHaveBeenCalled();
  });
});
