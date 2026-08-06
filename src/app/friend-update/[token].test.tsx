/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import FriendUpdateRespond from './[token]';

// Theme + hooks reach through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (built-in theme/colors).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));
// info-request (pulled in for field labels) imports expo-crypto at load; stub it.
jest.mock('expo-crypto', () => ({}));

// Only FRIEND_UPDATE_BASE_URL is read by the screen; keep the host stable.
jest.mock('@/lib/config', () => ({ FRIEND_UPDATE_BASE_URL: 'https://thedunbar.app' }));

const mockParams = { value: { token: 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op' } as { token?: string } };
const mockBack = jest.fn();
const mockReplace = jest.fn();
// Whether the navigation stack has anything to pop. A universal-link cold start
// (the responder's real case) has NO history, so `canGoBack()` is false.
const mockCanGoBack = { value: true };
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams.value,
  useRouter: () => ({
    back: mockBack,
    replace: mockReplace,
    canGoBack: () => mockCanGoBack.value,
  }),
}));

const mockFetch = jest.fn();
jest.mock('@/lib/fetch-timeout', () => ({
  fetchWithTimeout: (...args: unknown[]) => mockFetch(...args),
}));

const mockProfile = {
  phone: '+1 604 555 0100',
  email: 'me@example.com',
  mailingAddress: '123 Main St',
  birthday: '3/14/1990',
  image: '',
};
jest.mock('@/hooks/use-user-profile', () => ({
  useUserProfile: () => ({ profile: mockProfile }),
}));

const mockName = { value: 'Alex Rivera' };
jest.mock('@/hooks/use-user-display-name', () => ({
  useUserDisplayName: () => ({ name: mockName.value }),
}));

// The live GET response for the requested fields; mutated per-test.
let getResponse: { ok: boolean; status: number; body: unknown } = {
  ok: true,
  status: 200,
  body: { requesterName: 'Sam Lee', fields: ['mailing_address', 'birthday'], knownName: 'Alex R.' },
};
// The POST response; mutated per-test.
let postResponse: { ok: boolean; status: number; body: unknown } = {
  ok: true,
  status: 200,
  body: { ok: true, submittedAt: '2026-01-01T00:00:00.000Z' },
};

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

async function render(): Promise<TestRenderer.ReactTestRenderer> {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <FriendUpdateRespond />
      </SafeAreaProvider>,
    );
    // Flush the mount fetch + json + setState.
    await Promise.resolve();
    await Promise.resolve();
  });
  return tree;
}

const byA11yLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find((n) => n.props.accessibilityLabel === label);

const inputByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find((n) => n.props.accessibilityLabel === label && n.props.onChangeText);

beforeEach(() => {
  mockParams.value = { token: 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op' };
  mockName.value = 'Alex Rivera';
  mockProfile.phone = '+1 604 555 0100';
  mockProfile.email = 'me@example.com';
  mockProfile.mailingAddress = '123 Main St';
  mockProfile.birthday = '3/14/1990';
  mockBack.mockReset();
  mockReplace.mockReset();
  mockCanGoBack.value = true;
  getResponse = {
    ok: true,
    status: 200,
    body: {
      requesterName: 'Sam Lee',
      fields: ['mailing_address', 'birthday'],
      knownName: 'Alex R.',
    },
  };
  postResponse = { ok: true, status: 200, body: { ok: true, submittedAt: 'now' } };
  mockFetch.mockReset();
  mockFetch.mockImplementation((_url: string, init?: { method?: string }) => {
    const r = init?.method === 'POST' ? postResponse : getResponse;
    return Promise.resolve({ ok: r.ok, status: r.status, json: async () => r.body });
  });
});

describe('FriendUpdateRespond', () => {
  it('should render the requested fields, prefilled from the profile', async () => {
    const tree = await render();

    const mailing = inputByLabel(tree, 'Mailing address');
    const birthday = inputByLabel(tree, 'Birthday');

    expect(mailing.props.value).toBe('123 Main St');
    expect(birthday.props.value).toBe('3/14/1990');
  });

  it('should name the requester in the header when the GET returns it', async () => {
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());

    expect(flat).toContain('Sam Lee');
  });

  it('should POST the included fields with name inside answers', async () => {
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Share').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    const [, init] = mockFetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    const body = JSON.parse(init.body);
    expect(body).toEqual({
      answers: {
        mailing_address: '123 Main St',
        birthday: { month: 3, day: 14, year: 1990 },
        name: 'Alex Rivera',
      },
    });
  });

  it('should exclude a field toggled off from the POST body', async () => {
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Share Birthday').props.onPress();
    });
    await act(async () => {
      byA11yLabel(tree, 'Share').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    const [, init] = mockFetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    const body = JSON.parse(init.body);
    expect(body.answers.birthday).toBeUndefined();
    expect(body.answers.mailing_address).toBe('123 Main St');
  });

  it('should show the success state after a successful share', async () => {
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Share').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    const done = byA11yLabel(tree, 'Done');
    expect(done.props.accessibilityRole).toBe('button');
  });

  it('should pop the stack on Done when there is navigation history', async () => {
    mockCanGoBack.value = true;
    const tree = await render();
    await act(async () => {
      byA11yLabel(tree, 'Share').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => byA11yLabel(tree, 'Done').props.onPress());

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('should replace to the app home on Done when opened cold with no history (link cold start)', async () => {
    mockCanGoBack.value = false;
    const tree = await render();
    await act(async () => {
      byA11yLabel(tree, 'Share').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => byA11yLabel(tree, 'Done').props.onPress());

    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/today');
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('should dismiss the error state via Close even with no history', async () => {
    mockCanGoBack.value = false;
    getResponse = { ok: false, status: 404, body: { error: 'not_found' } };
    const tree = await render();

    act(() => byA11yLabel(tree, 'Close').props.onPress());

    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/today');
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('should show a retryable error when the POST fails', async () => {
    postResponse = { ok: false, status: 500, body: { error: 'storage_error' } };
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Share').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    const retry = byA11yLabel(tree, 'Share');
    expect(retry).toBeTruthy();
    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Something went wrong');
  });

  it('should show a not-found state when the request is missing', async () => {
    getResponse = { ok: false, status: 404, body: { error: 'not_found' } };
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Request not found');
  });

  it('should show an expired state for an expired request', async () => {
    getResponse = { ok: false, status: 410, body: { error: 'expired' } };
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('expired');
  });

  it('should expose accessible roles/labels on the interactive controls', async () => {
    const tree = await render();

    const share = byA11yLabel(tree, 'Share');
    const mailingToggle = byA11yLabel(tree, 'Share Mailing address');
    const nameInput = byA11yLabel(tree, 'Your name');

    expect(share.props.accessibilityRole).toBe('button');
    expect(mailingToggle.props.accessibilityRole).toBe('switch');
    expect(typeof mailingToggle.props.accessibilityState.checked).toBe('boolean');
    expect(nameInput.props.onChangeText).toBeInstanceOf(Function);
  });
});
