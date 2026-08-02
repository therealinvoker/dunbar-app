/// <reference types="jest" />
import { Platform } from 'react-native';

import {
  getRequestCapabilities,
  isTextBackExplainerDismissed,
  LINK_ONLY_CAPABILITIES,
  rememberedInfoRequestChoice,
  TEXT_BACK_EXPLAINER_DISMISSED_KEY,
} from './assistant-capabilities';

type ShellGlobal = {
  __DUNBAR_SQLJS_CLIENT__?: unknown;
  __dunbarCapabilities?: { get: () => Promise<unknown> } | undefined;
};

const w = window as unknown as ShellGlobal;
const ORIGINAL_OS = Platform.OS;

afterEach(() => {
  Platform.OS = ORIGINAL_OS;
  delete w.__DUNBAR_SQLJS_CLIENT__;
  delete w.__dunbarCapabilities;
});

describe('isTextBackExplainerDismissed', () => {
  it('should be dismissed for a remembered choice or the legacy "1" flag', () => {
    const link = isTextBackExplainerDismissed('link');
    const textback = isTextBackExplainerDismissed('textback');
    const legacy = isTextBackExplainerDismissed('1');
    const unset = isTextBackExplainerDismissed(undefined);
    const zero = isTextBackExplainerDismissed('0');

    expect(link).toBe(true);
    expect(textback).toBe(true);
    expect(legacy).toBe(true);
    expect(unset).toBe(false);
    expect(zero).toBe(false);
    expect(TEXT_BACK_EXPLAINER_DISMISSED_KEY).toBe('info_request_textback_explainer_dismissed');
  });
});

describe('rememberedInfoRequestChoice', () => {
  it('should return the remembered path for explicit choices', () => {
    const link = rememberedInfoRequestChoice('link');
    const textback = rememberedInfoRequestChoice('textback');

    expect(link).toBe('link');
    expect(textback).toBe('textback');
  });

  it('should be null when there is no explicit remembered choice', () => {
    const legacy = rememberedInfoRequestChoice('1');
    const unset = rememberedInfoRequestChoice(undefined);
    const zero = rememberedInfoRequestChoice('0');

    expect(legacy).toBeNull();
    expect(unset).toBeNull();
    expect(zero).toBeNull();
  });
});

describe('getRequestCapabilities', () => {
  it('should be link-only off the desktop shell (mobile / plain browser)', async () => {
    Platform.OS = 'ios';

    const caps = await getRequestCapabilities();

    expect(caps).toEqual(LINK_ONLY_CAPABILITIES);
  });

  it('should be link-only (desktop:true) on the shell when the bridge is absent', async () => {
    Platform.OS = 'web';
    w.__DUNBAR_SQLJS_CLIENT__ = {}; // desktop shell present…
    // …but no __dunbarCapabilities bridge installed.

    const caps = await getRequestCapabilities();

    expect(caps).toEqual({ desktop: true, fda: false, llm: false, path2Available: false });
  });

  it('should resolve path2Available when FDA + an available provider + enabled', async () => {
    Platform.OS = 'web';
    w.__DUNBAR_SQLJS_CLIENT__ = {};
    w.__dunbarCapabilities = { get: () => Promise.resolve({ fda: true, llm: { available: true } }) };

    const caps = await getRequestCapabilities();

    expect(caps).toEqual({ desktop: true, fda: true, llm: true, path2Available: true });
  });

  it('should NOT offer path2 when the text-back master switch is off', async () => {
    Platform.OS = 'web';
    w.__DUNBAR_SQLJS_CLIENT__ = {};
    w.__dunbarCapabilities = {
      get: () => Promise.resolve({ fda: true, llm: true, textBackEnabled: false }),
    };

    const caps = await getRequestCapabilities();

    expect(caps.path2Available).toBe(false);
    expect(caps.fda).toBe(true);
    expect(caps.llm).toBe(true);
  });

  it('should degrade to link-only (desktop:true) when the bridge throws', async () => {
    Platform.OS = 'web';
    w.__DUNBAR_SQLJS_CLIENT__ = {};
    w.__dunbarCapabilities = { get: () => Promise.reject(new Error('boom')) };

    const caps = await getRequestCapabilities();

    expect(caps).toEqual({ desktop: true, fda: false, llm: false, path2Available: false });
  });
});
