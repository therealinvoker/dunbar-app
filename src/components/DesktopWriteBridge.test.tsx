/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { DesktopWriteBridge } from './DesktopWriteBridge';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockCreate = jest.fn();
const mockUpdate = jest.fn();
jest.mock('@/lib/desktop-write-bridge', () => ({
  createFriend: (...a: unknown[]) => mockCreate(...a),
  updateFriend: (...a: unknown[]) => mockUpdate(...a),
}));

// The component only wires the live repository as deps; stub it so importing the component never
// touches the real data layer.
jest.mock('@/data/repository', () => ({
  getPerson: jest.fn(),
  createManualPerson: jest.fn(),
  setContactDetail: jest.fn(),
  setMailingAddress: jest.fn(),
  setBirthday: jest.fn(),
  setNote: jest.fn(),
}));

type CreateBridge = (input: unknown) => Promise<unknown>;
type UpdateBridge = (input: unknown) => Promise<unknown>;

const createBridge = (): CreateBridge =>
  (window as unknown as { __dunbarCreateFriend: CreateBridge }).__dunbarCreateFriend;
const updateBridge = (): UpdateBridge =>
  (window as unknown as { __dunbarUpdateFriend: UpdateBridge }).__dunbarUpdateFriend;

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<DesktopWriteBridge />);
  });
  return tree;
}

describe('DesktopWriteBridge', () => {
  let originalOS: typeof Platform.OS;

  beforeEach(() => {
    originalOS = Platform.OS;
    mockCreate.mockReset();
    mockUpdate.mockReset();
    delete (window as unknown as { __dunbarCreateFriend?: unknown }).__dunbarCreateFriend;
    delete (window as unknown as { __dunbarUpdateFriend?: unknown }).__dunbarUpdateFriend;
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should not install the bridges on native', () => {
    Platform.OS = 'ios';

    render();

    expect(createBridge()).toBeUndefined();
    expect(updateBridge()).toBeUndefined();
  });

  it('should route create_friend to the lib and resolve with its result on web', async () => {
    Platform.OS = 'web';
    mockCreate.mockResolvedValue({ ok: true, id: 'new_id', name: 'Ada', fields: [] });
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await createBridge()({ name: 'Ada' });
    });

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(resolved).toEqual({ ok: true, id: 'new_id', name: 'Ada', fields: [] });
  });

  it('should route update_friend to the lib and resolve with its result on web', async () => {
    Platform.OS = 'web';
    mockUpdate.mockResolvedValue({ ok: true, id: 'p1', fields: [] });
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await updateBridge()({ id: 'p1', phone: '555' });
    });

    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(resolved).toEqual({ ok: true, id: 'p1', fields: [] });
  });

  it('should resolve with a structured error instead of rejecting when the lib throws', async () => {
    Platform.OS = 'web';
    mockUpdate.mockRejectedValue(new Error('boom'));
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await updateBridge()({ id: 'p1' });
    });

    expect(resolved).toEqual({ ok: false, error: 'boom' });
  });

  it('should unregister the bridges on unmount', () => {
    Platform.OS = 'web';
    const tree = render();

    act(() => {
      tree.unmount();
    });

    expect(createBridge()).toBeUndefined();
    expect(updateBridge()).toBeUndefined();
  });
});
