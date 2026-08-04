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

const mockApplyContactPhoto = jest.fn();
// The component only wires the live repository as deps; stub it so importing the component never
// touches the real data layer.
jest.mock('@/data/repository', () => ({
  getPerson: jest.fn(),
  createManualPerson: jest.fn(),
  setContactDetail: jest.fn(),
  setMailingAddress: jest.fn(),
  setBirthday: jest.fn(),
  setNote: jest.fn(),
  applyContactPhotoUpdate: (...a: unknown[]) => mockApplyContactPhoto(...a),
}));

type CreateBridge = (input: unknown) => Promise<unknown>;
type UpdateBridge = (input: unknown) => Promise<unknown>;
type ApplyContactPhotoBridge = (input: unknown) => Promise<unknown>;

const createBridge = (): CreateBridge =>
  (window as unknown as { __dunbarCreateFriend: CreateBridge }).__dunbarCreateFriend;
const updateBridge = (): UpdateBridge =>
  (window as unknown as { __dunbarUpdateFriend: UpdateBridge }).__dunbarUpdateFriend;
const photoBridge = (): ApplyContactPhotoBridge =>
  (window as unknown as { __dunbarApplyContactPhoto: ApplyContactPhotoBridge }).__dunbarApplyContactPhoto;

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
    mockApplyContactPhoto.mockReset();
    delete (window as unknown as { __dunbarCreateFriend?: unknown }).__dunbarCreateFriend;
    delete (window as unknown as { __dunbarUpdateFriend?: unknown }).__dunbarUpdateFriend;
    delete (window as unknown as { __dunbarApplyContactPhoto?: unknown }).__dunbarApplyContactPhoto;
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should not install the bridges on native', () => {
    Platform.OS = 'ios';

    render();

    expect(createBridge()).toBeUndefined();
    expect(updateBridge()).toBeUndefined();
    expect(photoBridge()).toBeUndefined();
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

  it('should route a contact photo change to the repository and resolve with the applied flag on web', async () => {
    Platform.OS = 'web';
    mockApplyContactPhoto.mockResolvedValue(true);
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await photoBridge()({ id: 'p1', photo: 'data:image/jpeg;base64,QUFBQQ==' });
    });

    expect(mockApplyContactPhoto).toHaveBeenCalledWith('p1', 'data:image/jpeg;base64,QUFBQQ==');
    expect(resolved).toEqual({ ok: true, applied: true });
  });

  it('should resolve the contact-photo bridge with a structured error instead of rejecting when it throws', async () => {
    Platform.OS = 'web';
    mockApplyContactPhoto.mockRejectedValue(new Error('photo boom'));
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await photoBridge()({ id: 'p1', photo: 'data:image/jpeg;base64,QUFBQQ==' });
    });

    expect(resolved).toEqual({ ok: false, error: 'photo boom' });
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
    expect(photoBridge()).toBeUndefined();
  });
});
