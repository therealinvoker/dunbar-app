/// <reference types="jest" />
import { Platform } from 'react-native';

import { DESKTOP_RAIL_WIDTH, desktopRailInset, isDesktopShell } from './desktop-shell';

type ShellGlobal = { __DUNBAR_SQLJS_CLIENT__?: unknown };

const w = window as unknown as ShellGlobal;
const ORIGINAL_OS = Platform.OS;

afterEach(() => {
  Platform.OS = ORIGINAL_OS;
  delete w.__DUNBAR_SQLJS_CLIENT__;
});

describe('isDesktopShell', () => {
  it('should be false on native even when the shell client somehow exists', () => {
    Platform.OS = 'ios';
    w.__DUNBAR_SQLJS_CLIENT__ = {};

    const result = isDesktopShell();

    expect(result).toBe(false);
  });

  it('should be false on standalone web (no shell client installed)', () => {
    Platform.OS = 'web';
    delete w.__DUNBAR_SQLJS_CLIENT__;

    const result = isDesktopShell();

    expect(result).toBe(false);
  });

  it('should be true on web when the desktop preload installed the sql.js client', () => {
    Platform.OS = 'web';
    w.__DUNBAR_SQLJS_CLIENT__ = {};

    const result = isDesktopShell();

    expect(result).toBe(true);
  });
});

describe('desktopRailInset', () => {
  it('should be 0 when not running in the desktop shell', () => {
    Platform.OS = 'ios';

    const inset = desktopRailInset();

    expect(inset).toBe(0);
  });

  it('should equal the rail width when running in the desktop shell', () => {
    Platform.OS = 'web';
    w.__DUNBAR_SQLJS_CLIENT__ = {};

    const inset = desktopRailInset();

    expect(inset).toBe(DESKTOP_RAIL_WIDTH);
  });
});
