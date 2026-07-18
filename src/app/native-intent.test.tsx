/// <reference types="jest" />
import { redirectSystemPath } from './+native-intent';

// `expo-share-intent` is a native module; only `getShareExtensionKey` is used
// here, so mock it to the app's real key (`dunbarapp` scheme → `…ShareKey`).
jest.mock('expo-share-intent', () => ({
  getShareExtensionKey: jest.fn(() => 'dunbarappShareKey'),
}));

describe('redirectSystemPath', () => {
  it('should redirect a share-intent deep link to the app root so the hook owns /share', () => {
    const path =
      'dunbarapp://dataUrl=dunbarappShareKey?nonce=5B7790F3-4B1D-499A-B116-F524D0748FDA';

    const result = redirectSystemPath({ path, initial: true });

    expect(result).toBe('/');
  });

  it('should return an unrelated deep link unchanged', () => {
    const path = 'dunbarapp://person/42';

    const result = redirectSystemPath({ path, initial: false });

    expect(result).toBe('dunbarapp://person/42');
  });

  it('should normalise a friend-update universal link to the in-app respond route', () => {
    const token = 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op';

    const result = redirectSystemPath({
      path: `https://thedunbar.app/friend-update/${token}`,
      initial: true,
    });

    expect(result).toBe(`/friend-update/${token}`);
  });

  it('should normalise the custom-scheme friend-update link too', () => {
    const token = 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op';

    const result = redirectSystemPath({
      path: `dunbarapp://friend-update/${token}`,
      initial: false,
    });

    expect(result).toBe(`/friend-update/${token}`);
  });

  it('should leave a malformed friend-update link (bad token) unchanged', () => {
    const path = 'https://thedunbar.app/friend-update/short';

    const result = redirectSystemPath({ path, initial: false });

    expect(result).toBe('https://thedunbar.app/friend-update/short');
  });

  it('should return the original path when key lookup throws', () => {
    const { getShareExtensionKey } = jest.requireMock('expo-share-intent');
    getShareExtensionKey.mockImplementationOnce(() => {
      throw new Error('no scheme');
    });
    const path = 'dunbarapp://dataUrl=dunbarappShareKey?nonce=abc';

    const result = redirectSystemPath({ path, initial: true });

    expect(result).toBe('dunbarapp://dataUrl=dunbarappShareKey?nonce=abc');
  });
});
