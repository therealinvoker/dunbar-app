/// <reference types="jest" />
import { isDebugLoggingEnabled } from './debug-flag';

// The desktop shell's preload injects `globalThis.__dunbarDebug`; drive it per test.
type DebugWindow = { __dunbarDebug?: unknown };
const w = globalThis as unknown as DebugWindow;

beforeEach(() => {
  delete w.__dunbarDebug;
});

describe('isDebugLoggingEnabled', () => {
  it('should return true when the desktop shell injected __dunbarDebug === true', () => {
    w.__dunbarDebug = true;

    const enabled = isDebugLoggingEnabled();

    expect(enabled).toBe(true);
  });

  it('should return false when the global is absent (standalone web / native)', () => {
    const enabled = isDebugLoggingEnabled();

    expect(enabled).toBe(false);
  });

  it('should return false for non-strict-true injected values', () => {
    w.__dunbarDebug = 1;
    const enabledForOne = isDebugLoggingEnabled();

    w.__dunbarDebug = 'true';
    const enabledForString = isDebugLoggingEnabled();

    w.__dunbarDebug = false;
    const enabledForFalse = isDebugLoggingEnabled();

    expect(enabledForOne).toBe(false);
    expect(enabledForString).toBe(false);
    expect(enabledForFalse).toBe(false);
  });
});
