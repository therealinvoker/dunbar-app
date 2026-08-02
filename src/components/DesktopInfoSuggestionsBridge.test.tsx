/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { DesktopInfoSuggestionsBridge } from './DesktopInfoSuggestionsBridge';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockGetPerson = jest.fn();
jest.mock('@/data/repository', () => ({
  getPerson: (...a: unknown[]) => mockGetPerson(...a),
}));

const mockAdd = jest.fn();
jest.mock('@/hooks/use-info-suggestions', () => ({
  addInfoSuggestions: (...a: unknown[]) => mockAdd(...a),
}));

const mockShowUndoToast = jest.fn();
jest.mock('@/hooks/use-undo-toast', () => ({
  showUndoToast: (...a: unknown[]) => mockShowUndoToast(...a),
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ router: { push: (...a: unknown[]) => mockPush(...a) } }));

type ReceiveBridge = (payload: unknown) => Promise<unknown>;
const receiveBridge = (): ReceiveBridge =>
  (window as unknown as { __dunbarReceiveInfoSuggestions: ReceiveBridge }).__dunbarReceiveInfoSuggestions;

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<DesktopInfoSuggestionsBridge />);
  });
  return tree;
}

describe('DesktopInfoSuggestionsBridge', () => {
  let originalOS: typeof Platform.OS;

  beforeEach(() => {
    originalOS = Platform.OS;
    mockGetPerson.mockReset();
    mockAdd.mockReset();
    mockShowUndoToast.mockReset();
    mockPush.mockReset();
    delete (window as unknown as { __dunbarReceiveInfoSuggestions?: unknown }).__dunbarReceiveInfoSuggestions;
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should not install the bridge on native', () => {
    Platform.OS = 'ios';

    render();

    expect(receiveBridge()).toBeUndefined();
  });

  it('should store proposals and raise a review toast that navigates to the friend', async () => {
    Platform.OS = 'web';
    mockGetPerson.mockResolvedValue({ name: 'Jane Doe' });
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await receiveBridge()({
        suggestions: [
          {
            token: 'tok1',
            personId: 'p1',
            fields: ['email', 'phone'],
            answers: { email: 'jane@doe.com', phone: null },
            replyExcerpt: 'my email is jane@doe.com',
          },
        ],
      });
    });

    expect(resolved).toEqual({ ok: true, received: 1 }); // only the non-null email became an entry
    const [entries] = mockAdd.mock.calls[0] as [{ field: string; value: unknown }[]];
    expect(entries).toHaveLength(1);
    expect(entries[0].field).toBe('email');
    expect(entries[0].value).toBe('jane@doe.com');

    const [message, undo, actionLabel] = mockShowUndoToast.mock.calls[0] as [string, () => void, string];
    expect(message).toBe('Jane Doe texted back some updates — review');
    expect(actionLabel).toBe('Review');

    undo();
    expect(mockPush).toHaveBeenCalledWith('/person/p1');
  });

  it('should store a TOKEN-LESS (vCard) proposal and raise a "shared contact info" toast', async () => {
    Platform.OS = 'web';
    mockGetPerson.mockResolvedValue({ name: 'Jane Doe' });
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await receiveBridge()({
        suggestions: [
          {
            // No token → an unsolicited shared contact card matched by sender handle.
            personId: 'p1',
            fields: ['mailing_address'],
            answers: { mailing_address: '412 Main St, Reno, NV 89501' },
            replyExcerpt: 'Shared a contact card for Jane Doe',
          },
        ],
      });
    });

    expect(resolved).toEqual({ ok: true, received: 1 });
    const [entries] = mockAdd.mock.calls[0] as [{ field: string; token?: string }[]];
    expect(entries).toHaveLength(1);
    expect(entries[0].field).toBe('mailing_address');
    expect(entries[0].token).toBeUndefined(); // preserved token-less through the store entry

    const [message] = mockShowUndoToast.mock.calls[0] as [string];
    expect(message).toBe('Jane Doe shared updated contact info — review');
  });

  it('should no-op (no toast, no store write) when nothing has a confident value', async () => {
    Platform.OS = 'web';
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await receiveBridge()({
        suggestions: [{ token: 'tok1', personId: 'p1', fields: ['email'], answers: { email: null } }],
      });
    });

    expect(resolved).toEqual({ ok: true, received: 0 });
    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockShowUndoToast).not.toHaveBeenCalled();
  });

  it('should fall back to a generic name when the person lookup fails', async () => {
    Platform.OS = 'web';
    mockGetPerson.mockRejectedValue(new Error('no db'));
    render();

    await act(async () => {
      await receiveBridge()({
        suggestions: [{ token: 'tok1', personId: 'p1', fields: ['email'], answers: { email: 'x@y.com' } }],
      });
    });

    const [message] = mockShowUndoToast.mock.calls[0] as [string];
    expect(message).toBe('A friend texted back some updates — review');
  });

  it('should unregister the bridge on unmount', () => {
    Platform.OS = 'web';
    const tree = render();

    act(() => {
      tree.unmount();
    });

    expect(receiveBridge()).toBeUndefined();
  });
});
