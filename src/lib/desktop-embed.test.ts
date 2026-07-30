/// <reference types="jest" />
import { Platform } from 'react-native';

import { isDesktopEmbed, windowFrostBg, WINDOW_FROST_ALPHA } from './desktop-embed';

type ClientGlobal = { __DUNBAR_SQLJS_CLIENT__?: unknown };

const g = globalThis as ClientGlobal;

describe('isDesktopEmbed', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
    delete g.__DUNBAR_SQLJS_CLIENT__;
  });

  it('should be false on native even when the sql.js client somehow exists', () => {
    Platform.OS = 'ios';
    g.__DUNBAR_SQLJS_CLIENT__ = {};

    const result = isDesktopEmbed();

    expect(result).toBe(false);
  });

  it('should be false on standalone web when no desktop sql.js client is installed', () => {
    Platform.OS = 'web';

    const result = isDesktopEmbed();

    expect(result).toBe(false);
  });

  it('should be true on web when the desktop sql.js client is installed', () => {
    Platform.OS = 'web';
    g.__DUNBAR_SQLJS_CLIENT__ = {};

    const result = isDesktopEmbed();

    expect(result).toBe(true);
  });
});

describe('windowFrostBg', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
    delete g.__DUNBAR_SQLJS_CLIENT__;
  });

  it('should return the opaque themed color unchanged on native and standalone web', () => {
    Platform.OS = 'web';

    const standaloneWeb = windowFrostBg('#151718');

    expect(standaloneWeb).toBe('#151718');
  });

  it('should return a slightly-translucent themed color in the desktop embed', () => {
    Platform.OS = 'web';
    g.__DUNBAR_SQLJS_CLIENT__ = {};

    const embedded = windowFrostBg('#151718');

    expect(embedded).toBe(`rgba(21, 23, 24, ${WINDOW_FROST_ALPHA})`);
  });

  it('should stay more opaque than the desktop sidebar (60%) so main content stays legible', () => {
    const legibleAndSubtle = WINDOW_FROST_ALPHA > 0.6 && WINDOW_FROST_ALPHA < 1;

    expect(legibleAndSubtle).toBe(true);
  });
});
