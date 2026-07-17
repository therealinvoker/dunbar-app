/// <reference types="jest" />
import { act, create } from 'react-test-renderer';
import { createElement } from 'react';

import type { ShareIntent } from 'expo-share-intent';

import { useShareIntentRouting } from './use-share-intent-routing';

// `expo-share-intent` is a native module; drive its hook's return value from the
// test. `mock`-prefixed names are allowed inside a jest.mock factory.
const EMPTY_INTENT: ShareIntent = { files: null, text: null, webUrl: null, type: null };
let mockHasShareIntent = false;
let mockShareIntent: ShareIntent = EMPTY_INTENT;
const mockReset = jest.fn();
jest.mock('expo-share-intent', () => ({
  useShareIntent: () => ({
    isReady: true,
    hasShareIntent: mockHasShareIntent,
    shareIntent: mockShareIntent,
    resetShareIntent: mockReset,
    error: null,
  }),
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));

const Host = ({ ready }: { ready: boolean }) => {
  useShareIntentRouting(ready);
  return null;
};

describe('useShareIntentRouting', () => {
  beforeEach(() => {
    mockHasShareIntent = false;
    mockShareIntent = EMPTY_INTENT;
    mockReset.mockClear();
    mockPush.mockClear();
  });

  it('should route a shared url to /share with the payload and reset the intent', () => {
    mockHasShareIntent = true;
    mockShareIntent = {
      ...EMPTY_INTENT,
      type: 'weburl',
      text: 'Look: https://example.com',
      webUrl: 'https://example.com',
    };

    act(() => {
      create(createElement(Host, { ready: true }));
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/share',
      params: { text: 'Look: https://example.com', webUrl: 'https://example.com' },
    });
    expect(mockReset).toHaveBeenCalledTimes(1);
  });

  it('should forward a shared image uri as the imageUri param', () => {
    mockHasShareIntent = true;
    mockShareIntent = {
      ...EMPTY_INTENT,
      type: 'media',
      files: [
        {
          path: 'file:///shared/photo.jpg',
          mimeType: 'image/jpeg',
          fileName: 'photo.jpg',
          size: 1,
          width: 10,
          height: 10,
          duration: null,
        },
      ],
    };

    act(() => {
      create(createElement(Host, { ready: true }));
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/share',
      params: { imageUri: 'file:///shared/photo.jpg' },
    });
  });

  it('should not navigate when there is no share intent', () => {
    act(() => {
      create(createElement(Host, { ready: true }));
    });

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('should not navigate until the router is ready', () => {
    mockHasShareIntent = true;
    mockShareIntent = { ...EMPTY_INTENT, type: 'text', text: 'hello' };

    act(() => {
      create(createElement(Host, { ready: false }));
    });

    expect(mockPush).not.toHaveBeenCalled();
  });
});
