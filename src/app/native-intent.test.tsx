/// <reference types="jest" />
import { redirectSystemPath } from './+native-intent';

// `+native-intent` pulls in the circle-invite parser, which transitively reaches the SQLite-backed
// db (no native binding under Jest). Stub it to the no-db path so the module loads for these
// pure path-normalisation tests.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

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

  it('should normalise the https import universal link to the bare /import path (query preserved)', () => {
    const result = redirectSystemPath({
      path: 'https://thedunbar.app/import?host=10.0.0.2&port=5051&token=tok&mode=syncdevices',
      initial: true,
    });

    expect(result).toBe('/import?host=10.0.0.2&port=5051&token=tok&mode=syncdevices');
  });

  it('should STILL normalise the legacy dunbar://import custom scheme (back-compat)', () => {
    const result = redirectSystemPath({
      path: 'dunbar://import?host=10.0.0.2&port=5051&token=tok&mode=fulldb',
      initial: false,
    });

    expect(result).toBe('/import?host=10.0.0.2&port=5051&token=tok&mode=fulldb');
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
